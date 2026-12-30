"""One team per explicit creation request, including after a lost response."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from test_invite_mail import account

from frameout_api.main import create_app

REQUEST = {"name": "雨夜组", "request_id": "a" * 32}


def test_retry_returns_original_team_and_preserves_same_name_and_legacy_creates() -> None:
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    other = account(api, "other@example.test")

    def create(body: dict[str, str], headers: dict[str, str] = owner) -> str:
        reply = api.post("/teams", json=body, headers=headers)
        assert reply.status_code == 201
        assert reply.json()["role"] == "owner"
        return str(reply.json()["id"])

    original = create({**REQUEST, "name": " 雨夜组 "})
    assert create(REQUEST) == original
    another = create({**REQUEST, "request_id": "b" * 32})
    legacy = {"name": REQUEST["name"]}
    assert len({original, another, create(legacy), create(legacy)}) == 4
    assert create(REQUEST, other) != original
    assert len(api.get("/teams", headers=owner).json()["teams"]) == 4
    assert len(api.get("/teams", headers=other).json()["teams"]) == 1


def test_rejects_reuse_for_another_name_without_creating_or_changing_the_team() -> None:
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    first = api.post("/teams", json=REQUEST, headers=owner).json()
    changed = api.post("/teams", json={**REQUEST, "name": "海岸组"}, headers=owner)
    assert changed.status_code == 409
    assert changed.json()["error"]["code"] == "TEAM_REQUEST_CHANGED"
    assert api.post("/teams", json=REQUEST, headers=owner).json() == first
    assert len(api.get("/teams", headers=owner).json()["teams"]) == 1


def test_invalid_request_cannot_create_or_consume_a_team() -> None:
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    for invalid in ("", " ", "a" * 33, "g" * 32):
        body = {**REQUEST, "request_id": invalid}
        assert api.post("/teams", json=body, headers=owner).status_code == 422
    assert api.post("/teams", json={**REQUEST, "name": " "}, headers=owner).status_code == 422
    assert api.get("/teams", headers=owner).json()["teams"] == []
    assert api.post("/teams", json=REQUEST, headers=owner).status_code == 201


@pytest.mark.parametrize("same_name", [True, False])
def test_two_instances_serialize_the_same_request(tmp_path: Path, same_name: bool) -> None:
    url = f"sqlite:///{tmp_path / 'shared.db'}"
    workers = [TestClient(create_app(url, "internal")) for _ in range(2)]
    owner = account(workers[0], "owner@example.test")
    start = Barrier(2)

    def create(index: int) -> int:
        name = REQUEST["name"] if same_name or index == 0 else "晨光组"
        start.wait(timeout=5)
        return (
            workers[index].post("/teams", headers=owner, json={**REQUEST, "name": name}).status_code
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = sorted(pool.map(create, range(2)))
    assert statuses == ([201, 201] if same_name else [201, 409])
    # Reopening the database must not lose the record for explicit retries.
    reopened = TestClient(create_app(url, "internal"))
    [team] = reopened.get("/teams", headers=owner).json()["teams"]
    retry = reopened.post("/teams", headers=owner, json={**REQUEST, "name": team["name"]})
    assert retry.json()["id"] == team["id"]
