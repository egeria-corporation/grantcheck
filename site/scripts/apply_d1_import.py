"""Apply a D1 import built by build_d1_import.py, then verify dataset_vintage.

Wrangler's D1 import is retryable: a mid-file `Not currently importing anything` error
and a storage timeout both leave the database at the previous bookmark, and every
statement this loader emits is idempotent. This script retries those failures with
backoff, using the Wrangler version pinned in site/package.json rather than a floating
`wrangler@4` install.

`dataset_vintage` is the site's commit point. Verification compares that table to the
published manifest's dataset dates. Checking `organization.vintage` is not enough: a
partial load can stamp rows with the new vintage while `dataset_vintage` still holds
the previous month, which is how check.opengrants.io stayed on August 2026 after the
December index was published.

Usage:
    python apply_d1_import.py --dir DIR [--remote|--local] [--verify-only]

Catch-up after a stale site (once this code is on main):

    python site/scripts/build_d1_import.py --out /tmp/d1load
    python site/scripts/apply_d1_import.py --dir /tmp/d1load --remote

Requires CLOUDFLARE_API_TOKEN, and Wrangler installed in site/ (`pnpm install`).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
BASE = "https://index.check.opengrants.io"
UA = "grantcheck (+https://github.com/egeria-corporation/grantcheck)"

RETRYABLE_MARKERS = (
    "not currently importing anything",
    "storage operation exceeded timeout",
    "object to be reset",
    "exceeded its cpu time limit",
    "d1 db is overloaded",
    "network connection lost",
    "internal error",
    "sqlite_busy",
    "timed out",
)

MAX_ATTEMPTS = 5
INITIAL_BACKOFF_SECONDS = 4


def wrangler_bin() -> Path:
    binary = SITE / "node_modules" / ".bin" / "wrangler"
    if not binary.exists():
        raise SystemExit(
            "Wrangler is not installed in site/. Run `pnpm install` there so the "
            "pinned version in package.json is used."
        )
    return binary


def retryable(output: str) -> bool:
    lowered = output.lower()
    return any(marker in lowered for marker in RETRYABLE_MARKERS)


def run_wrangler(args: list[str], *, cwd: Path) -> subprocess.CompletedProcess[str]:
    command = [str(wrangler_bin()), *args]
    print("+", " ".join(command), flush=True)
    return subprocess.run(command, cwd=cwd, text=True, capture_output=True, check=False)


def execute_file(path: Path, *, remote: bool) -> None:
    location = "--remote" if remote else "--local"
    last_output = ""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        result = run_wrangler(
            ["d1", "execute", "grantcheck", location, f"--file={path}", "-y"],
            cwd=SITE,
        )
        output = (result.stdout or "") + (result.stderr or "")
        sys.stdout.write(result.stdout or "")
        sys.stderr.write(result.stderr or "")
        if result.returncode == 0:
            return
        last_output = output
        if attempt == MAX_ATTEMPTS or not retryable(output):
            raise SystemExit(
                f"wrangler failed on {path.name} (attempt {attempt}):\n{output[-4000:]}"
            )
        delay = INITIAL_BACKOFF_SECONDS * (2 ** (attempt - 1))
        print(
            f"retrying {path.name} in {delay}s after transient D1/Wrangler error "
            f"(attempt {attempt}/{MAX_ATTEMPTS})",
            flush=True,
        )
        time.sleep(delay)
    raise SystemExit(f"wrangler failed on {path.name}:\n{last_output[-4000:]}")


def execute_sql(sql: str, *, remote: bool) -> list[dict]:
    location = "--remote" if remote else "--local"
    last_output = ""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        result = run_wrangler(
            ["d1", "execute", "grantcheck", location, "--json", "--command", sql],
            cwd=SITE,
        )
        output = (result.stdout or "") + (result.stderr or "")
        if result.returncode == 0:
            start = (result.stdout or "").find("[")
            if start < 0:
                raise SystemExit(f"no JSON in wrangler output for: {sql}")
            return json.loads(result.stdout[start:])[0]["results"]
        last_output = output
        sys.stderr.write(output)
        if attempt == MAX_ATTEMPTS or not retryable(output):
            raise SystemExit(f"wrangler query failed (attempt {attempt}):\n{output[-4000:]}")
        delay = INITIAL_BACKOFF_SECONDS * (2 ** (attempt - 1))
        print(f"retrying query in {delay}s (attempt {attempt}/{MAX_ATTEMPTS})", flush=True)
        time.sleep(delay)
    raise SystemExit(f"wrangler query failed:\n{last_output[-4000:]}")


def apply_fts(clear: Path, slices: list[Path], *, remote: bool) -> None:
    """Rebuild FTS from delete-all, restarting the whole phase if a slice fails.

    A timed-out INSERT can commit before Wrangler reports failure. Replaying a single
    slice would then double those entries. Starting again from delete-all is idempotent.
    """
    last_error: BaseException | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            print(f"--- {clear.name}", flush=True)
            execute_file(clear, remote=remote)
            for path in slices:
                print(f"--- {path.name}", flush=True)
                execute_file(path, remote=remote)
            return
        except SystemExit as exc:
            last_error = exc
            if attempt == MAX_ATTEMPTS:
                break
            delay = INITIAL_BACKOFF_SECONDS * (2 ** (attempt - 1))
            print(
                f"FTS rebuild failed; restarting from delete-all in {delay}s "
                f"(attempt {attempt}/{MAX_ATTEMPTS})",
                flush=True,
            )
            time.sleep(delay)
    raise SystemExit(f"FTS rebuild failed after {MAX_ATTEMPTS} attempts: {last_error}")


def load_files(directory: Path) -> list[Path]:
    pre = directory / "000-pre.sql"
    vintage = directory / "999-vintage.sql"
    resets = sorted(directory.glob("005-reset-vintage-*.sql"))
    parts = sorted(directory.glob("part-*.sql"))
    post = sorted(
        p for p in directory.glob("*.sql") if p.name[:3].isdigit() and 900 <= int(p.name[:3]) <= 998
    )
    missing = [p.name for p in (pre, vintage) if not p.exists()]
    if missing:
        raise SystemExit(f"import directory {directory} is missing {', '.join(missing)}")
    if not resets:
        raise SystemExit(
            f"import directory {directory} is missing 005-reset-vintage-*.sql; "
            "rebuild the import so a same-vintage refresh can drop rows it does not rewrite"
        )
    if not parts:
        raise SystemExit(f"import directory {directory} has no part-*.sql files")
    if (directory / "999-post.sql").exists():
        raise SystemExit(
            "found legacy 999-post.sql; rebuild the import with the current "
            "build_d1_import.py so post-load work is split"
        )
    return [pre, *resets, *parts, *post, vintage]


def fetch_manifest() -> dict:
    request = urllib.request.Request(f"{BASE}/manifest.json", headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.loads(response.read())


def verify(manifest: dict, *, remote: bool) -> None:
    expected = {d["dataset"]: d["published"] for d in manifest["datasets"]}
    rows = execute_sql(
        "SELECT dataset, published, source_url, row_count FROM dataset_vintage",
        remote=remote,
    )
    got = {row["dataset"]: row["published"] for row in rows}
    missing = sorted(set(expected) - set(got))
    extra = sorted(set(got) - set(expected))
    mismatched = {
        dataset: (got[dataset], expected[dataset])
        for dataset in expected
        if dataset in got and got[dataset] != expected[dataset]
    }
    if missing or extra or mismatched:
        raise SystemExit(
            "dataset_vintage does not match the published manifest: "
            f"missing={missing} extra={extra} mismatched={mismatched}"
        )

    org = execute_sql(
        "SELECT COUNT(*) AS n, "
        "SUM(CASE WHEN vintage IS NULL THEN 1 ELSE 0 END) AS null_v, "
        "COUNT(DISTINCT vintage) AS vintages, "
        "MIN(vintage) AS min_v, MAX(vintage) AS max_v FROM organization",
        remote=remote,
    )[0]
    expected_rows = sum(int(shard["rows"]) for shard in manifest["shards"])
    # COUNT(DISTINCT), MIN, and MAX ignore NULL, so a leftover unstamped row would
    # otherwise look like a uniform vintage.
    vintage_ok = (
        int(org["null_v"] or 0) == 0
        and org["vintages"] == 1
        and org["min_v"] == manifest["vintage"]
        and org["max_v"] == manifest["vintage"]
    )
    if not vintage_ok:
        raise SystemExit(
            f"organization.vintage is {org['min_v']}..{org['max_v']} "
            f"({org['vintages']} distinct, {org['null_v']} null); "
            f"expected all rows at {manifest['vintage']}"
        )
    if int(org["n"]) != expected_rows:
        raise SystemExit(
            f"D1 holds {org['n']} organizations; the published manifest lists {expected_rows}"
        )
    print(
        f"D1 matches the published index: {org['n']:,} organizations at {manifest['vintage']}; "
        + ", ".join(f"{dataset} {published}" for dataset, published in sorted(expected.items()))
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", type=Path, help="directory written by build_d1_import.py")
    parser.add_argument("--remote", action="store_true", help="apply against remote D1")
    parser.add_argument("--local", action="store_true", help="apply against local D1")
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument(
        "--manifest",
        type=Path,
        help="manifest to verify against; defaults to the published R2 manifest",
    )
    args = parser.parse_args()

    if args.remote == args.local:
        raise SystemExit("pass exactly one of --remote or --local")
    if args.remote and not os.environ.get("CLOUDFLARE_API_TOKEN"):
        raise SystemExit("CLOUDFLARE_API_TOKEN is required for --remote")

    if not args.verify_only:
        if args.dir is None:
            raise SystemExit("--dir is required unless --verify-only")
        files = load_files(args.dir)
        fts_files = [path for path in files if path.name.startswith("930-fts-")]
        fts_clear = args.dir / "920-fts-clear.sql"
        fts_done = False
        for path in files:
            if path.name == "920-fts-clear.sql" or path.name.startswith("930-fts-"):
                if fts_done:
                    continue
                apply_fts(fts_clear, fts_files, remote=args.remote)
                fts_done = True
                continue
            print(f"--- {path.name}", flush=True)
            execute_file(path, remote=args.remote)

    if args.manifest:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    elif args.dir and (args.dir / "manifest.json").exists() and not args.remote:
        manifest = json.loads((args.dir / "manifest.json").read_text(encoding="utf-8"))
    else:
        manifest = fetch_manifest()
    verify(manifest, remote=args.remote)
    return 0


if __name__ == "__main__":
    sys.exit(main())
