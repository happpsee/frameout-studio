"""The movie is private even when the browser can seek. No cloud storage is contacted."""

import sqlite3
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect

from frameout_api.main import create_app
from frameout_api.share_routes import bounds
from frameout_api.store import Store

INTERNAL = {"X-Internal-Token": "internal"}
FILM = b"0000ftypisom12345678"
JPEG = b"\xff\xd8\xffdata"
FILES = {
    "film": ("movie.mp4", FILM, "video/mp4"),
    "board": ("a.jpg", JPEG, "image/jpeg"),
    "character": ("b.jpg", JPEG, "image/jpeg"),
}


class PrivateBucket(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    objects: ClassVar[dict[str, bytes]] = {}
    ranges: ClassVar[list[str]] = []
    fail_cleanup = False
    fail_still = False

    def do_PUT(self) -> None:
        if (
            not self.headers.get("Authorization")
            or self.headers.get("Cache-Control") != "private, no-store"
        ):
            self.send_error(403)
            return
        if self.fail_still and self.path.endswith("/1"):
            self.send_error(403)
            return
        self.objects[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        if not self.headers.get("Authorization") or "?" in self.path:
            self.send_error(403)
            return
        data = self.objects[self.path]
        header = self.headers.get("Range")
        if header:
            self.ranges.append(header)
            start, end = header.removeprefix("bytes=").split("-")
            data = data[int(start) : int(end) + 1]
        self.send_response(206 if header else 200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self) -> None:
        if self.fail_cleanup:
            self.send_error(403)
            return
        self.objects.pop(self.path, None)
        self.send_response(204)
        self.end_headers()

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def bucket(monkeypatch: pytest.MonkeyPatch) -> Iterator[type[PrivateBucket]]:
    class Bucket(PrivateBucket):
        objects: ClassVar[dict[str, bytes]] = {}
        ranges: ClassVar[list[str]] = []

    server = ThreadingHTTPServer(("127.0.0.1", 0), Bucket)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    monkeypatch.setenv("FRAMEOUT_S3_ENDPOINT", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("FRAMEOUT_S3_REGION", "us-east-1")
    monkeypatch.setenv("FRAMEOUT_S3_BUCKET", "private")
    monkeypatch.setenv("FRAMEOUT_S3_PREFIX", "studio/")
    monkeypatch.setenv("FRAMEOUT_S3_ACCESS_KEY_ID", "test-id")
    monkeypatch.setenv("FRAMEOUT_S3_SECRET_ACCESS_KEY", "test-secret")
    monkeypatch.setenv("FRAMEOUT_S3_PATH_STYLE", "1")
    monkeypatch.setenv("FRAMEOUT_PUBLIC_URL", "https://studio.example/")
    try:
        yield Bucket
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def register(api: TestClient, email: str) -> dict[str, str]:
    response = api.post(
        "/accounts", json={"email": email, "password": "12345678"}, headers=INTERNAL
    )
    return {**INTERNAL, "Authorization": "Bearer " + response.json()["token"]}


def test_share(tmp_path: Path, bucket: type[PrivateBucket]) -> None:
    url = f"sqlite:///{tmp_path}/share.sqlite"
    api = TestClient(create_app(url, "internal", tmp_path))
    owner = register(api, "owner@x.co")
    other = register(api, "other@x.co")
    assert api.post("/shares", headers=INTERNAL).status_code == 401
    result = api.post(
        "/shares",
        headers=owner,
        files=FILES,
        data={"title": "我的电影 <script>", "description": '"><script>alert(1)</script>'},
    )
    assert result.status_code == 201, result.text
    link = result.json()
    assert link["url"] == "https://studio.example/s/" + link["id"]
    assert len(link["id"]) == 32
    assert len(bucket.objects) == 3
    assert all(
        "/private/studio/shares/" in path and link["id"] not in path for path in bucket.objects
    )
    assert api.get("/shares", headers=owner).json() == {"enabled": True, "shares": [link]}
    assert api.get("/shares", headers=other).json()["shares"] == []
    path = "/s/" + link["id"]
    delete = "/shares/" + link["id"]
    assert api.delete(delete, headers=other).status_code == 404
    personal = api.post("/me/tokens", headers=owner, json={"name": "script"}).json()["token"]
    script = {**INTERNAL, "Authorization": "Bearer " + personal}
    assert api.get("/shares", headers=script).status_code == 403
    assert api.post("/shares", headers=script).status_code == 403
    assert api.delete(delete, headers=script).status_code == 403

    api = TestClient(create_app(url, "internal", tmp_path))
    assert api.get(path).status_code == 403
    page = api.get(path, headers=INTERNAL)
    assert page.status_code == 200
    assert "我的电影 &lt;script&gt;" in page.text and "<script>" not in page.text
    assert "owner@x.co" not in page.text and "X-Amz" not in page.text
    assert "playsinline" in page.text and "分镜" in page.text and "角色" in page.text
    assert "no-store" in page.headers["cache-control"]
    assert page.headers["referrer-policy"] == "no-referrer"
    assert "default-src 'none'" in page.headers["content-security-policy"]
    movie = path + "/0"
    metadata = api.head(movie, headers=INTERNAL)
    assert metadata.headers["content-length"] == str(len(FILM))
    assert metadata.headers["accept-ranges"] == "bytes"
    assert api.get(movie, headers=INTERNAL).content == FILM
    assert api.get(path + "/1", headers=INTERNAL).content == JPEG
    assert api.get(path + "/3", headers=INTERNAL).status_code == 404
    for header, expected in [("2-5", FILM[2:6]), ("14-", FILM[14:]), ("-2", FILM[-2:])]:
        response = api.get(movie, headers={**INTERNAL, "Range": "bytes=" + header})
        assert response.status_code == 206
        assert response.headers["content-length"] == str(len(expected))
        assert response.headers["content-range"].endswith("/20")
        assert response.content == expected
    assert bucket.ranges == ["bytes=2-5", "bytes=14-19", "bytes=18-19"]
    invalid = api.get(movie, headers={**INTERNAL, "Range": "bytes=40-"})
    assert invalid.status_code == 416 and invalid.headers["content-range"] == "bytes */20"
    assert api.delete(delete, headers=owner).status_code == 204
    assert not bucket.objects
    assert api.get("/shares", headers=owner).json()["shares"] == []
    assert api.get(path, headers=INTERNAL).status_code == 404
    assert api.get(movie, headers={**INTERNAL, "Range": "bytes=0-"}).status_code == 404


def test_failure_cleanup_and_revocation(tmp_path: Path, bucket: type[PrivateBucket]) -> None:
    api = TestClient(create_app("sqlite://", "internal", tmp_path))
    owner = register(api, "owner@x.co")
    upload = {"title": "Only movie"}
    bad = {**FILES, "character": ("a.jpg", b"not jpeg", "image/jpeg")}
    response = api.post("/shares", headers=owner, files=bad, data=upload)
    assert response.status_code == 400
    assert not bucket.objects
    bucket.fail_still = True
    assert api.post("/shares", headers=owner, files=FILES, data=upload).status_code == 502
    assert not bucket.objects and not api.get("/shares", headers=owner).json()["shares"]
    result = api.post("/shares", headers=owner, files={"film": FILES["film"]}, data=upload)
    token = result.json()["id"]
    path = "/s/" + token
    assert "<img" not in api.get(path, headers=INTERNAL).text
    bucket.fail_cleanup = True
    assert api.delete("/shares/" + token, headers=owner).status_code == 204
    assert bucket.objects
    assert api.get(path, headers=INTERNAL).status_code == 404
    assert api.head(path + "/0", headers=INTERNAL).status_code == 404


def test_no_bucket(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FRAMEOUT_S3_BUCKET", raising=False)
    api = TestClient(create_app("sqlite://", "internal", tmp_path))
    owner = register(api, "owner@x.co")
    assert not api.get("/shares", headers=owner).json()["enabled"]
    assert api.post("/shares", headers=owner).status_code == 503


@pytest.mark.parametrize("invalid", ["0", "-1", "1.5", "+2", "36501", "１", "private-value"])
def test_invalid_share_policy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, invalid: str
) -> None:
    monkeypatch.setenv("FRAMEOUT_FILM_SHARE_MAX_DAYS", invalid)
    with pytest.raises(ValueError, match="FRAMEOUT_FILM_SHARE_MAX_DAYS") as error:
        create_app("sqlite://", "internal", tmp_path)
    assert "private-value" not in str(error.value)


def test_film_lifetime(
    tmp_path: Path, bucket: type[PrivateBucket], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path}/share.sqlite"
    monkeypatch.setenv("FRAMEOUT_FILM_SHARE_MAX_DAYS", " 007 ")
    api = TestClient(create_app(url, "internal", tmp_path))
    owner = register(api, "owner@x.co")
    assert api.get("/shares/policy", headers=INTERNAL).status_code == 401
    pat = api.post("/me/tokens", headers=owner, json={"name": "script"}).json()["token"]
    script = {**INTERNAL, "Authorization": "Bearer " + pat}
    assert api.get("/shares/policy", headers=script).status_code == 403
    policy = {"enabled": True, "max_days": 7, "max_film_bytes": 250 * 1024 * 1024}
    assert api.get("/shares/policy", headers=owner).json() == policy
    for bad in ["", "-1", "0", "8", "1.5", "+2", "１", "1" * 100, ["1", "2"]]:
        response = api.post(
            "/shares", headers=owner, files=FILES, data={"title": "old", "expires_in_days": bad}
        )
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "SHARE_LIFETIME"
    assert not bucket.objects
    start = datetime(2027, 1, 1, tzinfo=UTC)
    monkeypatch.setattr("frameout_api.shares._now", lambda: start)
    data = {"title": "Full duration"}
    full = api.post("/shares", headers=owner, files=FILES, data=data).json()
    assert datetime.fromisoformat(full["expires_at"]) == start + timedelta(days=7)
    data = {"title": "Short", "expires_in_days": "1"}
    short = api.post("/shares", headers=owner, files=FILES, data=data).json()
    assert not short["expired"] and datetime.fromisoformat(short["created_at"]) == start
    assert datetime.fromisoformat(short["expires_at"]) == start + timedelta(days=1)
    path = "/s/" + short["id"]
    assert api.get(path, headers=INTERNAL).status_code == 200
    # Pausing and clearing the limit must not extend existing links.
    monkeypatch.setenv("FRAMEOUT_DISABLE_FILM_SHARING", "1")
    paused = TestClient(create_app(url, "internal", tmp_path))
    assert paused.get("/shares/policy", headers=owner).json() == {**policy, "enabled": False}
    assert paused.get(path, headers=INTERNAL).status_code == 404
    monkeypatch.setattr("frameout_api.shares._now", lambda: start + timedelta(days=1))
    monkeypatch.delenv("FRAMEOUT_DISABLE_FILM_SHARING")
    monkeypatch.delenv("FRAMEOUT_FILM_SHARE_MAX_DAYS")
    api = TestClient(create_app(url, "internal", tmp_path))
    assert api.get("/shares/policy", headers=owner).json() == {**policy, "max_days": None}
    assert api.get("/s/" + full["id"], headers=INTERNAL).status_code == 200
    for suffix in ["", "/0", "/1", "/2"]:
        assert api.get(path + suffix, headers=INTERNAL).status_code == 404
        assert api.head(path + suffix, headers=INTERNAL).status_code == 404
    assert api.get(path + "/0", headers={**INTERNAL, "Range": "bytes=0-"}).status_code == 404
    assert not bucket.ranges
    links = api.get("/shares", headers=owner).json()["shares"]
    expired = next(link for link in links if link["id"] == short["id"])
    assert expired == {**short, "url": "", "expired": True}
    assert len(bucket.objects) == 6
    assert api.delete("/shares/" + short["id"], headers=owner).status_code == 204
    assert len(bucket.objects) == 3


def test_existing_share_migrates_without_expiry(
    tmp_path: Path, bucket: type[PrivateBucket], monkeypatch: pytest.MonkeyPatch
) -> None:
    db = tmp_path / "legacy.sqlite"
    url = f"sqlite:///{db}"
    monkeypatch.delenv("FRAMEOUT_FILM_SHARE_MAX_DAYS", raising=False)
    api = TestClient(create_app(url, "internal", tmp_path))
    owner = register(api, "owner@x.co")
    old = api.post("/shares", headers=owner, files=FILES, data={"title": "old"}).json()
    assert old["expires_at"] is None and not old["expired"]
    with sqlite3.connect(db) as conn:
        conn.execute("ALTER TABLE film_shares DROP COLUMN expires_at")
    monkeypatch.setenv("FRAMEOUT_FILM_SHARE_MAX_DAYS", "1")
    # Exercise the shared schema upgrade without generating FastAPI routes in parallel.
    with ThreadPoolExecutor(max_workers=2) as workers:
        stores = list(workers.map(Store, [url, url]))
    for store in stores:
        columns = inspect(store.engine).get_columns("film_shares")
        assert "expires_at" in {column["name"] for column in columns}
        store.engine.dispose()
    api = TestClient(create_app(url, "internal", tmp_path))
    assert api.get("/shares", headers=owner).json()["shares"] == [old]
    assert api.get("/s/" + old["id"] + "/0", headers=INTERNAL).content == FILM


def test_invalid_and_clamped_ranges() -> None:
    for invalid in [
        "bytes=1-0",
        "bytes=-",
        "bytes=-0",
        "bytes=1-2,5-6",
        "items=0-1",
        "bytes=" + "9" * 50 + "-",
    ]:
        assert bounds(invalid, 20) is None
    assert bounds("bytes=1-99", 20) == (1, 19)
    assert bounds("bytes=-99", 20) == (0, 19)


SHARING_POLICY = "FRAMEOUT_DISABLE_FILM_SHARING"


def assert_unavailable(api: TestClient, token: str) -> None:
    for suffix in ["", "/0", "/1", "/2"]:
        for method in ["HEAD", "GET"]:
            for extra in [{}, {"Range": "bytes=1-3"}, {"Range": "bytes=900-"}]:
                reply = api.request(method, "/s/" + token + suffix, headers={**INTERNAL, **extra})
                assert reply.status_code == 404
                assert "accept-ranges" not in reply.headers and "content-range" not in reply.headers
                assert "Private film" not in reply.text and token not in reply.text
                assert FILM not in reply.content and JPEG not in reply.content


def test_sharing_pause_stops_uploads_and_public_reads_but_allows_owner_revocation(
    bucket: type[PrivateBucket], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = f"sqlite:///{tmp_path / 'film.db'}"
    monkeypatch.setenv(SHARING_POLICY, "")
    api = TestClient(create_app(db, "internal", tmp_path))
    owner = register(api, "owner@example.org")
    other = register(api, "other@example.org")
    payload = {"title": "Private film"}
    keep, drop = [
        api.post("/shares", headers=owner, files=FILES, data=payload).json() for _ in range(2)
    ]
    assert len(bucket.objects) == 6

    monkeypatch.setenv(SHARING_POLICY, "1")
    paused = TestClient(create_app(db, "internal", tmp_path))
    assert not paused.get("/shares/policy", headers=owner).json()["enabled"]
    listing = paused.get("/shares", headers=owner).json()
    assert listing["enabled"] is False
    assert sorted(listing["shares"], key=lambda link: link["id"]) == sorted(
        [{**keep, "url": ""}, {**drop, "url": ""}], key=lambda link: link["id"]
    )
    assert paused.get("/shares", headers=other).json() == {"enabled": False, "shares": []}
    blocked = paused.post("/shares", headers=owner, files=FILES, data=payload)
    assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "FILM_SHARING_DISABLED"
    assert paused.post("/shares", headers=INTERNAL).status_code == 401
    assert_unavailable(paused, keep["id"])
    assert not bucket.ranges and len(bucket.objects) == 6
    delete = "/shares/" + drop["id"]
    assert paused.delete(delete, headers=other).status_code == 404
    assert paused.delete(delete, headers=owner).status_code == 204
    assert len(bucket.objects) == 3

    monkeypatch.setenv(SHARING_POLICY, "0")
    resumed = TestClient(create_app(db, "internal", tmp_path))
    assert resumed.get("/shares", headers=owner).json() == {"enabled": True, "shares": [keep]}
    assert_unavailable(resumed, drop["id"])
    path = "/s/" + keep["id"]
    assert "Private film" in resumed.get(path, headers=INTERNAL).text
    assert resumed.head(path + "/0", headers=INTERNAL).status_code == 200
    seek = resumed.get(path + "/0", headers={**INTERNAL, "Range": "bytes=1-3"})
    assert seek.status_code == 206 and seek.content == FILM[1:4]
    assert resumed.get(path + "/2", headers=INTERNAL).content == JPEG


@pytest.mark.parametrize("missing", ["FRAMEOUT_S3_BUCKET", "FRAMEOUT_PUBLIC_URL"])
def test_incomplete_config_does_not_publish_unusable_links_or_prevent_revocation(
    missing: str, bucket: type[PrivateBucket], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = f"sqlite:///{tmp_path / 'film.db'}"
    monkeypatch.delenv(SHARING_POLICY, raising=False)
    api = TestClient(create_app(db, "internal", tmp_path))
    owner = register(api, "owner@example.org")
    link = api.post("/shares", headers=owner, files=FILES, data={"title": "Private film"}).json()
    with monkeypatch.context() as settings:
        settings.delenv(missing)
        incomplete = TestClient(create_app(db, "internal", tmp_path))
        assert incomplete.get("/shares", headers=owner).json() == {
            "enabled": False,
            "shares": [{**link, "url": ""}],
        }
        blocked = incomplete.post("/shares", headers=owner)
        assert blocked.status_code == 503 and blocked.json()["error"]["code"] == "SHARING_OFF"
        assert_unavailable(incomplete, link["id"])
        assert incomplete.delete("/shares/" + link["id"], headers=owner).status_code == 204
        # A missing bucket prevents file cleanup but cannot undo the durable revocation.
        assert len(bucket.objects) == (3 if missing == "FRAMEOUT_S3_BUCKET" else 0)
    restored = TestClient(create_app(db, "internal", tmp_path))
    assert restored.get("/shares", headers=owner).json() == {"enabled": True, "shares": []}
    assert restored.get("/s/" + link["id"], headers=INTERNAL).status_code == 404


@pytest.mark.parametrize("value", ["true", "01", " 1 ", "private-value"])
def test_bad_sharing_policy_stops_startup(value: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(SHARING_POLICY, value)
    with pytest.raises(ValueError, match=SHARING_POLICY) as error:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(error.value)
