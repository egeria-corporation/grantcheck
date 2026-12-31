"""D1 import SQL layout and apply-script helpers.

The hosted site stayed on the August 2026 vintages because post-load work ran as one
D1 execution that timed out, Wrangler failures were swallowed, and verification looked
at organization.vintage rather than dataset_vintage. These tests lock the split files,
the commit-point order, and the retry classifier.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "site" / "scripts"


def load_script(name: str):
    path = SCRIPTS / name
    spec = importlib.util.spec_from_file_location(name.replace(".py", ""), path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


build = load_script("build_d1_import.py")
apply = load_script("apply_d1_import.py")

MANIFEST = {
    "vintage": "2026-12",
    "datasets": [
        {
            "dataset": "bmf",
            "published": "2026-12-07",
            "row_count": 10,
            "source_url": "https://www.irs.gov/pub/irs-soi/eo1.csv",
        },
        {
            "dataset": "pub78",
            "published": "2026-12-17",
            "row_count": 8,
            "source_url": "https://apps.irs.gov/pub/epostcard/data-download-pub78.zip",
        },
    ],
    "shards": [{"file": "shard-00.sqlite.zst", "rows": 3, "sha256": "abc"}],
}


def test_post_load_sql_is_split_and_vintage_is_last(tmp_path: Path) -> None:
    written = build.write_post_load_sql(tmp_path, MANIFEST)
    names = [path.name for path in written]

    assert "999-post.sql" not in names
    assert not (tmp_path / "999-post.sql").exists()
    assert names[0] == "000-pre.sql"
    assert names[1] == "005-reset-vintage-00.sql"
    assert names[-1] == "999-vintage.sql"
    assert "900-index-state-name.sql" in names
    assert "901-index-name.sql" in names
    assert "920-fts-clear.sql" in names
    assert any(name.startswith("005-reset-vintage-") for name in names)
    assert any(name.startswith("910-prune-") for name in names)
    assert any(name.startswith("930-fts-") for name in names)

    vintage_sql = (tmp_path / "999-vintage.sql").read_text()
    assert "INSERT OR REPLACE INTO dataset_vintage" in vintage_sql
    assert "2026-12-07" in vintage_sql
    assert "2026-12-17" in vintage_sql
    assert "CREATE INDEX" not in vintage_sql
    assert "organization_fts" not in vintage_sql

    combined = "\n".join(path.read_text() for path in written)
    assert combined.index("UPDATE organization SET vintage = NULL") < combined.index("CREATE INDEX")
    assert combined.index("CREATE INDEX") < combined.index("DELETE FROM organization")
    assert combined.index("DELETE FROM organization") < combined.index("delete-all")
    assert combined.index("delete-all") < combined.index("INSERT OR REPLACE INTO dataset_vintage")


def test_legacy_combined_post_file_is_removed(tmp_path: Path) -> None:
    (tmp_path / "999-post.sql").write_text("-- stale\n")
    build.write_post_load_sql(tmp_path, MANIFEST)
    assert not (tmp_path / "999-post.sql").exists()


def test_prune_and_fts_cover_every_ein_prefix(tmp_path: Path) -> None:
    build.write_post_load_sql(tmp_path, MANIFEST)
    reset = "\n".join(p.read_text() for p in sorted(tmp_path.glob("005-reset-vintage-*.sql")))
    prune = "\n".join(p.read_text() for p in sorted(tmp_path.glob("910-prune-*.sql")))
    fts = "\n".join(p.read_text() for p in sorted(tmp_path.glob("930-fts-*.sql")))
    for prefix in range(100):
        start = f"{prefix:02d}0000000"
        assert start in reset
        assert start in prune
        assert start in fts
    assert "UPDATE organization SET vintage = NULL" in reset
    assert "vintage IS NOT '2026-12'" in prune
    # A 10-digit sentinel sorts before every 9-digit EIN that starts with 2-9, so the
    # prefix-99 window has to end after '999999999' rather than at '1000000000'.
    assert "1000000000" not in reset
    assert "1000000000" not in prune
    assert "1000000000" not in fts
    for sql in (reset, prune, fts):
        assert "ein >= '990000000' AND ein < '99:'" in sql
        assert "990000000" < "999999999" < "99:"
        assert not ("990000000" < "1000000000")


def test_load_files_orders_commit_point_last(tmp_path: Path) -> None:
    build.write_post_load_sql(tmp_path, MANIFEST)
    (tmp_path / "part-001.sql").write_text("SELECT 1;\n")
    files = apply.load_files(tmp_path)
    names = [path.name for path in files]
    assert names[0] == "000-pre.sql"
    assert names[1] == "005-reset-vintage-00.sql"
    assert names.index("005-reset-vintage-09.sql") < names.index("part-001.sql")
    assert names[-1] == "999-vintage.sql"
    assert names.index("920-fts-clear.sql") < names.index("930-fts-00.sql")


def test_load_files_requires_vintage_reset(tmp_path: Path) -> None:
    build.write_post_load_sql(tmp_path, MANIFEST)
    (tmp_path / "part-001.sql").write_text("SELECT 1;\n")
    for path in tmp_path.glob("005-reset-vintage-*.sql"):
        path.unlink()
    with pytest.raises(SystemExit, match=r"005-reset-vintage"):
        apply.load_files(tmp_path)


def test_load_files_rejects_legacy_combined_post(tmp_path: Path) -> None:
    build.write_post_load_sql(tmp_path, MANIFEST)
    (tmp_path / "part-001.sql").write_text("SELECT 1;\n")
    (tmp_path / "999-post.sql").write_text("SELECT 1;\n")
    with pytest.raises(SystemExit, match=r"legacy 999-post\.sql"):
        apply.load_files(tmp_path)


def test_retryable_wrangler_errors() -> None:
    assert apply.retryable("ERROR Not currently importing anything.")
    assert apply.retryable(
        "D1 DB storage operation exceeded timeout which caused object to be reset."
    )
    assert not apply.retryable("no such table: organization")


def test_verify_compares_dataset_vintage_to_manifest(monkeypatch: pytest.MonkeyPatch) -> None:
    queries: list[str] = []

    def fake_sql(sql: str, *, remote: bool) -> list[dict]:
        queries.append(sql)
        if "dataset_vintage" in sql:
            return [
                {"dataset": "bmf", "published": "2026-08-10", "source_url": "x", "row_count": 1},
                {"dataset": "pub78", "published": "2026-08-11", "source_url": "y", "row_count": 1},
            ]
        return [{"n": 3, "null_v": 0, "vintages": 1, "min_v": "2026-12", "max_v": "2026-12"}]

    monkeypatch.setattr(apply, "execute_sql", fake_sql)
    with pytest.raises(SystemExit, match="dataset_vintage does not match"):
        apply.verify(MANIFEST, remote=True)
    assert any("dataset_vintage" in q for q in queries)


def test_verify_accepts_matching_manifest(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_sql(sql: str, *, remote: bool) -> list[dict]:
        if "dataset_vintage" in sql:
            return [
                {
                    "dataset": d["dataset"],
                    "published": d["published"],
                    "source_url": d["source_url"],
                    "row_count": d["row_count"],
                }
                for d in MANIFEST["datasets"]
            ]
        return [{"n": 3, "null_v": 0, "vintages": 1, "min_v": "2026-12", "max_v": "2026-12"}]

    monkeypatch.setattr(apply, "execute_sql", fake_sql)
    apply.verify(MANIFEST, remote=False)


def test_verify_rejects_null_vintage(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_sql(sql: str, *, remote: bool) -> list[dict]:
        if "dataset_vintage" in sql:
            return [
                {
                    "dataset": d["dataset"],
                    "published": d["published"],
                    "source_url": d["source_url"],
                    "row_count": d["row_count"],
                }
                for d in MANIFEST["datasets"]
            ]
        return [{"n": 3, "null_v": 1, "vintages": 1, "min_v": "2026-12", "max_v": "2026-12"}]

    monkeypatch.setattr(apply, "execute_sql", fake_sql)
    with pytest.raises(SystemExit, match="1 null"):
        apply.verify(MANIFEST, remote=False)


def test_ingest_workflow_fails_loudly_and_runs_monthly() -> None:
    workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/ingest.yml").read_text()
    assert "continue-on-error: true" not in workflow
    assert 'cron: "0 9 18 * *"' in workflow
    assert 'cron: "0 9 8-14 * 2"' not in workflow
    assert "npm install --no-audit --no-fund --silent wrangler@4" not in workflow
    assert "--silent" not in workflow
    assert "dataset_vintage" in workflow or "apply_d1_import.py" in workflow
    assert "gh release upload" not in workflow
    assert "pnpm@10.33.4" in workflow


def test_pnpm_allows_required_dependency_builds() -> None:
    workspace = (Path(__file__).resolve().parents[1] / "site/pnpm-workspace.yaml").read_text()
    assert '"@biomejs/biome": set this to true or false' not in workspace
    assert '"@biomejs/biome": true' in workspace
    assert "esbuild: true" in workspace
    assert "workerd: true" in workspace
    package = (Path(__file__).resolve().parents[1] / "site/package.json").read_text()
    assert '"packageManager": "pnpm@10.33.4"' in package
