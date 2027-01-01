"""Exercise the maintenance command in a fresh process against disposable SQLite and S3."""

import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from test_shares import FILES, INTERNAL, PrivateBucket, register

from frameout_api.main import create_app

pytest_plugins = ["test_shares"]


def command(url: str, *args: str, **changes: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "frameout_api.share_cleanup", *args],
        env={**os.environ, "FRAMEOUT_DATABASE_URL": url, **changes},
        capture_output=True,
        check=False,
        text=True,
        timeout=20,
    )


def test_retry_only_failed_parts_of_revoked_share(
    tmp_path: Path, bucket: type[PrivateBucket]
) -> None:
    url = f"sqlite:///{tmp_path / 'shares.db'}"
    deleted: list[str] = []
    original = bucket.do_DELETE

    def flaky(self: PrivateBucket) -> None:
        deleted.append(self.path)
        if self.path.endswith("/1"):
            self.send_error(403)
        else:
            original(self)

    with TestClient(create_app(url, "internal", tmp_path)) as api:
        owner = register(api, "studio@example.org")

        def upload() -> str:
            result = api.post(
                "/shares", headers=owner, files=FILES, data={"title": "private title"}
            )
            assert result.status_code == 201
            return str(result.json()["id"])

        active = upload()
        keep = bucket.objects.copy()
        revoked = upload()
        with patch.object(bucket, "do_DELETE", flaky):
            assert api.delete("/shares/" + revoked, headers=owner).status_code == 204
        assert len(bucket.objects) == 4 and len(deleted) == 3
        assert api.get("/s/" + revoked, headers=INTERNAL).status_code == 404

    def record(self: PrivateBucket) -> None:
        deleted.append(self.path)
        original(self)

    with patch.object(bucket, "do_DELETE", record):
        preview = command(url)
        assert preview.returncode == 0 and "pending=1" in preview.stdout
        assert len(deleted) == 3 and len(bucket.objects) == 4
        mismatch = command(url, "--apply", FRAMEOUT_S3_PREFIX="other/")
        assert mismatch.returncode == 1 and "pending=1" in mismatch.stdout
        assert len(deleted) == 3
        retry = command(url, "--apply", FRAMEOUT_S3_SECRET_ACCESS_KEY="rotated-secret")
        assert retry.returncode == 0 and "pending=0" in retry.stdout
        assert bucket.objects == keep
        assert len(deleted) == 4 and deleted[-1].endswith("/1")
        assert command(url, "--apply").returncode == 0 and len(deleted) == 4
        for result in (preview, mismatch, retry):
            for private in (active, revoked, "private title", "rotated-secret", "test-secret"):
                assert private not in result.stdout + result.stderr
    with TestClient(create_app(url, "internal", tmp_path)) as api:
        assert api.get("/s/" + revoked, headers=INTERNAL).status_code == 404
        assert api.get("/s/" + active, headers=INTERNAL).status_code == 200


def test_recover_after_missing_storage_and_respect_limit(
    tmp_path: Path, bucket: type[PrivateBucket], monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "missing-bucket.db"
    url = f"sqlite:///{path}"
    with TestClient(create_app(url, "internal", tmp_path)) as api:
        owner = register(api, "studio@example.org")
        links = [
            api.post("/shares", headers=owner, files=FILES, data={"title": title}).json()["id"]
            for title in ("expired", "old", "second", "first")
        ]
    with sqlite3.connect(path) as db:
        db.execute(
            "UPDATE film_shares SET expires_at='2020-01-01 00:00:00' WHERE token=?", links[:1]
        )
        db.execute(
            "UPDATE film_shares SET remaining_parts=NULL, storage_id=NULL, revoked=1 WHERE token=?",
            links[1:2],
        )
    with monkeypatch.context() as offline:
        offline.delenv("FRAMEOUT_S3_BUCKET")
        with TestClient(create_app(url, "internal", tmp_path)) as api:
            for token in links[2:]:
                assert api.delete("/shares/" + token, headers=owner).status_code == 204
            assert api.head("/s/" + links[2], headers=INTERNAL).status_code == 404
        assert len(bucket.objects) == 12
        blocked = command(url, "--apply")
        assert blocked.returncode == 1 and "pending=2 legacy=1 attempted=0" in blocked.stdout
    # Only the two explicitly revoked, destination-bound rows are eligible.
    first = command(url, "--apply", "--limit", "1")
    assert first.returncode == 1 and "pending=1 legacy=1 attempted=1" in first.stdout
    assert len(bucket.objects) == 9
    second = command(url, "--apply")
    assert second.returncode == 0 and "pending=0 legacy=1 attempted=1" in second.stdout
    assert len(bucket.objects) == 6
    with sqlite3.connect(path) as db:
        keep = db.execute(
            "SELECT folder FROM film_shares WHERE token IN (?, ?)", links[:2]
        ).fetchall()
        assert all(any(folder in key for key in bucket.objects) for (folder,) in keep)


def test_preview_never_creates_or_migrates_db_or_initializes_s3(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from frameout_api.share_cleanup import main
    from frameout_api.store import Store

    path = tmp_path / "private-name.db"
    url = f"sqlite:///{path}"
    missing = command(url)
    assert missing.returncode == 2 and not path.exists()
    assert "private-name" not in missing.stdout + missing.stderr
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE other (id INTEGER)")
    assert command(url).returncode == 2
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT name FROM sqlite_master").fetchall() == [("other",)]
    Store(url).engine.dispose()
    monkeypatch.setenv("FRAMEOUT_DATABASE_URL", url)
    with patch("frameout_api.share_cleanup.VideoStore") as storage:
        assert main([]) == 0
        storage.assert_not_called()
    assert command(url, "--apply", "--limit", "0").returncode == 2


def test_requires_explicit_apply_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from frameout_api.share_cleanup import main

    monkeypatch.setenv("FRAMEOUT_DATABASE_URL", f"sqlite:///{tmp_path}/unneeded.db")
    with patch("frameout_api.share_cleanup.retry") as retry:
        with pytest.raises(SystemExit) as error:
            main(["--app"])
        assert error.value.code == 2
        retry.assert_not_called()


def test_upgrade_keeps_old_links_and_does_not_replay_unbound_deletions(
    tmp_path: Path, bucket: type[PrivateBucket], monkeypatch: pytest.MonkeyPatch
) -> None:
    from concurrent.futures import ThreadPoolExecutor

    from frameout_api.store import Store

    path = tmp_path / "before.db"
    url = f"sqlite:///{path}"
    with TestClient(create_app(url, "internal", tmp_path)) as api:
        owner = register(api, "old@example.org")
        link = api.post("/shares", headers=owner, files=FILES, data={"title": "old"}).json()["id"]
    with sqlite3.connect(path) as db:
        db.execute("ALTER TABLE film_shares DROP COLUMN storage_id")
        db.execute("ALTER TABLE film_shares DROP COLUMN remaining_parts")
    with ThreadPoolExecutor(max_workers=2) as workers:
        for store in workers.map(Store, [url, url]):
            store.engine.dispose()
    with TestClient(create_app(url, "internal", tmp_path)) as api:
        assert api.get("/s/" + link, headers=INTERNAL).status_code == 200
        assert api.delete("/shares/" + link, headers=owner).status_code == 204
        assert not bucket.objects
    monkeypatch.setenv("FRAMEOUT_S3_PREFIX", "another/")
    with (
        TestClient(create_app(url, "internal", tmp_path)) as api,
        patch.object(bucket, "do_DELETE", autospec=True, side_effect=bucket.do_DELETE) as delete,
    ):
        assert api.delete("/shares/" + link, headers=owner).status_code == 204
        assert command(url, "--apply").returncode == 0
        delete.assert_not_called()
