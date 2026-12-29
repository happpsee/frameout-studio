"""Exercise boto3's actual HTTP requests and presigner against a local S3 stand-in."""

import hashlib
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
import requests
from fastapi.testclient import TestClient

from frameout_api.main import create_app

INTERNAL = {"X-Internal-Token": "internal"}
PICTURE = b"\x89PNG test picture"
HASH = hashlib.sha256(PICTURE).hexdigest()
KEY = "/private/studio/team-media/" + HASH


@dataclass
class Bucket:
    objects: dict[str, bytes] = field(default_factory=dict)
    writes: list[str] = field(default_factory=list)
    checks: list[str] = field(default_factory=list)
    denied: bool = False
    race: bool = False


@pytest.fixture
def bucket(monkeypatch: pytest.MonkeyPatch) -> Iterator[Bucket]:
    state = Bucket()

    class Handler(BaseHTTPRequestHandler):
        def do_HEAD(self) -> None:
            state.checks.append(self.path)
            self.send_response(403 if state.denied else 200 if self.path in state.objects else 404)
            self.end_headers()

        def do_PUT(self) -> None:
            if self.headers.get("If-None-Match") != "*" or not self.headers.get("Authorization"):
                self.send_error(400)
                return
            state.objects[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
            state.writes.append(self.path)
            self.send_response(412 if state.race else 200)
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlsplit(self.path)
            params = parse_qs(parsed.query)
            if (
                "X-Amz-Signature" not in params
                or "Authorization" in self.headers
                or "X-Internal-Token" in self.headers
            ):
                self.send_error(403)
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(state.objects[parsed.path])

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    monkeypatch.setenv("FRAMEOUT_S3_ENDPOINT", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("FRAMEOUT_S3_REGION", "us-east-1")
    monkeypatch.setenv("FRAMEOUT_S3_BUCKET", "private")
    monkeypatch.setenv("FRAMEOUT_S3_PREFIX", "studio/")
    monkeypatch.setenv("FRAMEOUT_S3_ACCESS_KEY_ID", "test-id")
    monkeypatch.setenv("FRAMEOUT_S3_SECRET_ACCESS_KEY", "test-secret")
    monkeypatch.setenv("FRAMEOUT_S3_PATH_STYLE", "1")
    try:
        yield state
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def register(api: TestClient, email: str) -> dict[str, str]:
    response = api.post(
        "/accounts", json={"email": email, "password": "12345678"}, headers=INTERNAL
    )
    return {**INTERNAL, "Authorization": "Bearer " + response.json()["token"]}


def team(api: TestClient, owner: dict[str, str]) -> str:
    return str(api.post("/teams", json={"name": "team"}, headers=owner).json()["id"])


def test_signed_access_and_team_deduplication(tmp_path: Path, bucket: Bucket) -> None:
    api = TestClient(create_app("sqlite://", "internal", tmp_path))
    owner = register(api, "owner@x.co")
    ann = register(api, "ann@x.co")
    first, second = team(api, owner), team(api, owner)
    path = f"/teams/{first}/media/{HASH}"
    other = f"/teams/{second}/media/{HASH}"
    api.post(f"/teams/{first}/invites", json={"email": "ann@x.co"}, headers=owner)
    png = {"Content-Type": "image/png"}
    assert api.put(path, content=PICTURE, headers={**ann, **png}).status_code == 403
    assert api.put(path, content=b"wrong", headers={**owner, **png}).status_code == 400
    assert not bucket.checks

    for target in (path, path):
        assert api.put(target, content=PICTURE, headers={**owner, **png}).status_code == 204
    # Knowing another team's digest is not access. Check before looking in the bucket.
    checks = len(bucket.checks)
    assert api.get(other + "/access", headers=owner).status_code == 404
    assert api.get(other, headers=ann).status_code == 404
    assert len(bucket.checks) == checks
    assert api.put(other, content=PICTURE, headers={**owner, **png}).status_code == 204
    assert bucket.writes == [KEY]
    assert bucket.objects == {KEY: PICTURE}
    assert not (tmp_path / HASH).exists()

    access = api.get(path + "/access", headers=ann)
    assert access.headers["cache-control"] == "no-store"
    assert access.json()["user_id"] == 2
    url = access.json()["url"]
    assert urlsplit(url).path == KEY
    assert parse_qs(urlsplit(url).query)["X-Amz-Expires"] == ["600"]
    assert requests.get(url, timeout=5).content == PICTURE
    redirected = api.get(path, headers=ann, follow_redirects=False)
    assert redirected.status_code == 302
    assert "X-Amz-Signature=" in redirected.headers["location"]
    assert "no-store" in redirected.headers["cache-control"]

    assert api.delete(f"/teams/{first}/members/2", headers=owner).status_code == 204
    assert api.get(path + "/access", headers=ann).status_code == 404
    assert api.get(path, headers=ann, follow_redirects=False).status_code == 404


def test_old_volume_migrates_on_demand(
    tmp_path: Path, bucket: Bucket, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = f"sqlite:///{tmp_path / 'legacy.db'}"
    with monkeypatch.context() as local:
        local.delenv("FRAMEOUT_S3_BUCKET")
        api = TestClient(create_app(db, "internal", tmp_path))
        owner = register(api, "owner@x.co")
        path = f"/teams/{team(api, owner)}/media/{HASH}"
        png = {**owner, "Content-Type": "image/png"}
        assert api.put(path, content=PICTURE, headers=png).status_code == 204
        assert api.get(path + "/access", headers=owner).json()["url"] is None

    cloud = TestClient(create_app(db, "internal", tmp_path))
    original = tmp_path / HASH
    assert original.read_bytes() == PICTURE
    original.write_bytes(b"corrupt")
    assert cloud.get(path + "/access", headers=owner).status_code == 502
    assert not bucket.writes
    original.write_bytes(PICTURE)
    for _ in range(2):
        assert cloud.get(path + "/access", headers=owner).json()["url"]
    assert bucket.writes == [KEY]
    assert original.read_bytes() == PICTURE


def test_storage_failure_does_not_publish_or_fall_back_to_disk(
    tmp_path: Path, bucket: Bucket
) -> None:
    api = TestClient(create_app("sqlite://", "internal", tmp_path))
    owner = register(api, "owner@x.co")
    path = f"/teams/{team(api, owner)}/media/{HASH}"
    png = {**owner, "Content-Type": "image/png"}
    bucket.denied = True
    failed = api.put(path, content=PICTURE, headers=png)
    assert failed.status_code == 502
    assert failed.json()["error"]["code"] == "MEDIA_STORE_UNAVAILABLE"
    assert not (tmp_path / HASH).exists()
    assert api.get(path + "/access", headers=owner).status_code == 404
    bucket.denied = False
    bucket.race = True
    assert api.put(path, content=PICTURE, headers=png).status_code == 204
    assert api.get(path + "/access", headers=owner).json()["url"]
