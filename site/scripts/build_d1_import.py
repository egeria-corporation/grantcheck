"""Build the SQL to load the whole published index into D1.

Development and deployment tooling, not part of the shipped library. It reuses the published
index rather than re-running the ingest, so what lands in D1 is exactly what the CLI reads —
the two surfaces cannot diverge on the data, only on interpretation, and the parity test
covers interpretation.

Three constraints from D1 shape the output:

  * a single SQL statement may not exceed 100 KB, so rows are batched into multi-row INSERTs
    and each batch is closed before it reaches the limit;
  * `wrangler d1 execute --file` accepts up to 5 GB, but a single enormous file is
    all-or-nothing and gives no progress, so the output is split into numbered parts;
  * the secondary indexes are dropped before the load and recreated after. Maintaining two
    B-trees across 3.2M inserts costs far more than rebuilding them once at the end;
  * a single post-load file that recreates indexes, deletes stale rows, rebuilds FTS, and
    writes `dataset_vintage` exceeds D1's storage timeout and rolls the commit point back.
    Those steps are emitted as separate files so each execution finishes, and so
    `dataset_vintage` is written only after the rest has succeeded;
  * stale-row deletion keys off `organization.vintage`. A same-vintage rebuild would
    otherwise leave rows the previous load already stamped, so the refresh clears
    `vintage` before rewriting the table.

Usage:
    python build_d1_import.py [--shards N] [--out DIR]

    --shards N   stop after N shards. For measuring before committing to a full run.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
import urllib.request
from pathlib import Path

import zstandard

BASE = "https://index.check.opengrants.io"
# Cloudflare answers the default Python-urllib agent with a 403 that never reaches the
# bucket. The same trap has now cost this project three separate debugging sessions.
UA = "grantcheck (+https://github.com/egeria-corporation/grantcheck)"

# Comfortably under D1's 100 KB statement ceiling, with room for one more long row.
MAX_STATEMENT_BYTES = 80_000

# Rows per output file. Small enough that a failure loses minutes rather than an hour.
ROWS_PER_PART = 250_000

# How many two-digit EIN prefixes share one prune or FTS file. Small enough that each
# D1 execution finishes; large enough that the apply loop is not hundreds of round trips.
PREFIXES_PER_POST_FILE = 10


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=300) as response:
        return response.read()


def literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def _write_sql(path: Path, body: str) -> None:
    path.write_text(body if body.endswith("\n") else body + "\n", encoding="utf-8", newline="\n")


def _prefix_bounds(lo: int) -> tuple[str, str]:
    """Inclusive-exclusive EIN bounds for a two-digit prefix, as 9-digit strings.

    Prefix 99 cannot end at ``1000000000``. SQLite compares EINs as text, and every
    9-digit EIN from ``200000000`` upward is greater than that 10-digit sentinel, so
    ``ein < '1000000000'`` matches no organization whose EIN starts with 99. ``':'`` is
    the character after ``'9'``, so ``ein < '99:'`` covers ``990000000`` through ``999999999``.
    """
    start = f"{lo:02d}0000000"
    end = f"{lo + 1:02d}0000000" if lo < 99 else "99:"
    return start, end


def write_post_load_sql(out: Path, manifest: dict) -> list[Path]:
    """Emit the post-load SQL as separate files, commit point last.

    Index rebuild, stale-row deletion, FTS rebuild, and the `dataset_vintage` write used to
    share one `999-post.sql`. D1 timed that file out (`storage operation exceeded timeout`)
    and rolled the whole execution back, so the site kept serving the previous vintage even
    after a load that had otherwise finished. Each step now has its own file, and the
    vintage write is last and alone.
    """
    vintage = manifest["vintage"]
    written: list[Path] = []

    # A previous generator wrote one combined 999-post.sql. Leaving it behind would let an
    # old apply path run the timeout-prone file after the split files had already succeeded.
    stale = out / "999-post.sql"
    if stale.exists():
        stale.unlink()

    pre = out / "000-pre.sql"
    _write_sql(
        pre, "DROP INDEX IF EXISTS idx_org_state_name;\nDROP INDEX IF EXISTS idx_org_name;\n"
    )
    written.append(pre)

    # Prune deletes rows whose vintage is not the vintage being loaded. A previous load of
    # this same vintage already stamped every surviving row, so organizations the IRS has
    # since dropped would keep that stamp and survive. Clear the stamp first; the load
    # rewrites the rows that are still in the index, and prune then removes the rest.
    for batch, lo in enumerate(range(0, 100, PREFIXES_PER_POST_FILE)):
        statements = []
        for prefix in range(lo, min(lo + PREFIXES_PER_POST_FILE, 100)):
            start, end = _prefix_bounds(prefix)
            statements.append(
                f"UPDATE organization SET vintage = NULL WHERE ein >= '{start}' AND ein < '{end}';"
            )
        path = out / f"005-reset-vintage-{batch:02d}.sql"
        _write_sql(
            path,
            "-- Clear vintage stamps so a same-vintage rebuild can drop rows it does not rewrite.\n"
            + "\n".join(statements)
            + "\n",
        )
        written.append(path)

    index_state = out / "900-index-state-name.sql"
    _write_sql(
        index_state,
        "-- Rebuild the secondary indexes dropped for the load, one statement per file so a\n"
        "-- timeout cannot roll back an index that already finished.\n"
        "CREATE INDEX IF NOT EXISTS idx_org_state_name ON organization(state, name);\n",
    )
    written.append(index_state)

    index_name = out / "901-index-name.sql"
    _write_sql(
        index_name,
        "CREATE INDEX IF NOT EXISTS idx_org_name ON organization(name);\n",
    )
    written.append(index_name)

    # `IS NOT` rather than `!=` so that rows predating the vintage column (NULL) are caught.
    for batch, lo in enumerate(range(0, 100, PREFIXES_PER_POST_FILE)):
        statements = []
        for prefix in range(lo, min(lo + PREFIXES_PER_POST_FILE, 100)):
            start, end = _prefix_bounds(prefix)
            statements.append(
                "DELETE FROM organization WHERE vintage IS NOT "
                f"{literal(vintage)} AND ein >= '{start}' AND ein < '{end}';"
            )
        path = out / f"910-prune-{batch:02d}.sql"
        _write_sql(
            path,
            "-- Drop organizations the new index no longer contains, sliced by EIN prefix.\n"
            + "\n".join(statements)
            + "\n",
        )
        written.append(path)

    fts_clear = out / "920-fts-clear.sql"
    _write_sql(
        fts_clear,
        "-- External-content FTS5 is not kept in sync by triggers; see schema.sql.\n"
        "-- `delete-all` makes a re-run idempotent instead of doubling every entry.\n"
        "INSERT INTO organization_fts(organization_fts) VALUES('delete-all');\n",
    )
    written.append(fts_clear)

    # The documented one-liner `INSERT INTO organization_fts(organization_fts)
    # VALUES('rebuild')` builds the whole index inside a single statement, and over 3.3M
    # rows D1 rejects it: "D1 DB exceeded its CPU time limit and was reset". Slicing does
    # identical work in pieces that finish. Sliced by EIN prefix rather than by rowid
    # because EINs are stable and known in advance, while rowids shift as INSERT OR REPLACE
    # rewrites rows.
    for batch, lo in enumerate(range(0, 100, PREFIXES_PER_POST_FILE)):
        statements = []
        for prefix in range(lo, min(lo + PREFIXES_PER_POST_FILE, 100)):
            start, end = _prefix_bounds(prefix)
            statements.append(
                "INSERT INTO organization_fts(rowid, name) SELECT rowid, name FROM organization "
                f"WHERE ein >= '{start}' AND ein < '{end}';"
            )
        path = out / f"930-fts-{batch:02d}.sql"
        _write_sql(path, "\n".join(statements) + "\n")
        written.append(path)

    vintage_sql = "\n".join(
        "INSERT OR REPLACE INTO dataset_vintage (dataset, published, source_url, row_count) "
        f"VALUES ({literal(d['dataset'])},{literal(d['published'])},"
        f"{literal(d['source_url'])},{d['row_count']});"
        for d in manifest["datasets"]
    )
    vintage_path = out / "999-vintage.sql"
    _write_sql(
        vintage_path,
        "-- The commit point, written last. Until dataset_vintage moves, the site keeps\n"
        "-- reporting the previous vintage — which is true, because a partial load has not\n"
        "-- finished becoming the new one.\n" + vintage_sql + "\n",
    )
    written.append(vintage_path)
    return written


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shards", type=int, default=0, help="stop after N shards (0 = all)")
    parser.add_argument("--out", type=Path, required=True, help="output directory")
    args = parser.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    manifest = json.loads(fetch(f"{BASE}/manifest.json"))
    shards = manifest["shards"]
    if args.shards:
        shards = shards[: args.shards]

    vintage = manifest["vintage"]
    print(f"index vintage {vintage}, {len(shards)} of {len(manifest['shards'])} shards")

    columns: list[str] = []
    total_rows = 0
    part = 0
    part_rows = 0
    handle = None
    pending: list[str] = []
    pending_bytes = 0

    def open_part() -> None:
        nonlocal handle, part, part_rows
        part += 1
        part_rows = 0
        path = args.out / f"part-{part:03d}.sql"
        handle = path.open("w", encoding="utf-8", newline="\n")

    def flush() -> None:
        """Close the current multi-row INSERT and write it."""
        nonlocal pending, pending_bytes
        if not pending or handle is None:
            return
        handle.write(
            f"INSERT OR REPLACE INTO organization ({','.join(columns)}) VALUES\n"
            + ",\n".join(pending)
            + ";\n"
        )
        pending = []
        pending_bytes = 0

    open_part()
    with tempfile.TemporaryDirectory() as work:
        for n, shard in enumerate(shards, 1):
            blob = fetch(f"{BASE}/{vintage}/{shard['file']}")
            raw = zstandard.ZstdDecompressor().decompress(blob, max_output_size=2 * 1024**3)
            db_path = Path(work) / "shard.sqlite"
            db_path.write_bytes(raw)

            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            cursor = conn.execute("SELECT * FROM organization")
            if not columns:
                # `vintage` is ours, not the shard's: it is how the refresh identifies rows
                # the new index no longer contains, so they can be deleted rather than
                # lingering as organizations the site reports on and the CLI does not.
                columns = [d[0] for d in cursor.description] + ["vintage"]

            for row in cursor:
                values = [literal(row[c]) for c in columns[:-1]] + [literal(vintage)]
                tuple_sql = "(" + ",".join(values) + ")"
                if pending_bytes + len(tuple_sql) > MAX_STATEMENT_BYTES:
                    flush()
                pending.append(tuple_sql)
                pending_bytes += len(tuple_sql) + 2
                total_rows += 1
                part_rows += 1

                if part_rows >= ROWS_PER_PART:
                    flush()
                    if handle:
                        handle.close()
                    open_part()
            conn.close()
            db_path.unlink()

            if n % 20 == 0 or n == len(shards):
                print(f"  {n}/{len(shards)} shards, {total_rows:,} rows", flush=True)

    flush()
    if handle:
        handle.close()

    (args.out / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    write_post_load_sql(args.out, manifest)

    parts = sorted(args.out.glob("part-*.sql"))
    total_bytes = sum(p.stat().st_size for p in parts)
    print(f"\n{total_rows:,} rows in {len(parts)} parts, {total_bytes / 1024**2:,.0f} MB of SQL")
    if total_rows:
        print(f"{total_bytes / total_rows:.0f} bytes of SQL per row")
    return 0


if __name__ == "__main__":
    sys.exit(main())
