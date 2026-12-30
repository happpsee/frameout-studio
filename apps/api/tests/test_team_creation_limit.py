"""Creation limits count existing owners and preserve signed-in retries."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from test_invite_mail import account

from frameout_api.main import create_app
from frameout_api.store import Store
from frameout_api.teams import Teams

LIMIT = "FRAMEOUT_TEAM_CREATION_LIMIT"
FIRST = {"name": "潮汐组", "request_id": "a" * 32}
NEXT = {"name": "海岸组", "request_id": "b" * 32}


def test_startup_rejects_invalid_limits_without_exposing_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Store("sqlite://")
    for value in (
        "-1",
        "-0",
        "1.5",
        "+1",
        "1e2",
        "６",
        "9007199254740992",
        "1" * 5000,
        "private-value",
    ):
        monkeypatch.setenv(LIMIT, value)
        with pytest.raises(ValueError, match=LIMIT) as exc:
            Teams(store.session)
        assert "private-value" not in str(exc.value)
    for value, expected in (
        (" ", None),
        ("000", 0),
        (" 002 ", 2),
        ("9007199254740991", 9007199254740991),
    ):
        monkeypatch.setenv(LIMIT, value)
        assert Teams(store.session).creation_limit == expected


def test_limits_apply_per_creator_including_legacy_clients_but_exclude_joined_teams(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(LIMIT, "1")
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    guest = account(api, "guest@example.test")
    original = api.post("/teams", json={"name": "旧版客户端"}, headers=owner).json()
    invite = api.post(
        f"/teams/{original['id']}/invites", json={"email": "guest@example.test"}, headers=owner
    )
    assert invite.status_code == 200
    assert api.post("/teams", json=FIRST, headers=guest).status_code == 201
    for headers, body in ((owner, FIRST), (guest, {"name": "旧版客户端"})):
        reply = api.post("/teams", json=body, headers=headers)
        assert reply.status_code == 409
        assert reply.json()["error"]["code"] == "TEAM_CREATION_LIMIT"
        assert "1" in reply.json()["error"]["message"]
    assert len(api.get("/teams", headers=guest).json()["teams"]) == 2


def test_policy_changes_keep_history_and_prioritize_retries_over_quota(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path / 'upgrade.db'}"

    def restart(limit: str) -> TestClient:
        monkeypatch.setenv(LIMIT, limit)
        return TestClient(create_app(url, "internal"))

    original = restart("")
    owner = account(original, "owner@example.test")
    guest = account(original, "guest@example.test")
    created = original.post("/teams", json=FIRST, headers=owner).json()
    assert original.post("/teams", json={"name": "旧版客户端"}, headers=owner).status_code == 201
    reduced = restart("1")
    assert reduced.post("/teams", json=NEXT, headers=owner).status_code == 409
    assert len(reduced.get("/teams", headers=owner).json()["teams"]) == 2

    closed = restart("0")
    retry = closed.post("/teams", json=FIRST, headers=owner)
    assert retry.status_code == 201 and retry.json()["id"] == created["id"]
    mismatch = closed.post("/teams", json={**FIRST, "name": "不同的名字"}, headers=owner)
    assert mismatch.json()["error"]["code"] == "TEAM_REQUEST_CHANGED"
    for body in (NEXT, {"name": "旧版客户端"}):
        blocked = closed.post("/teams", json=body, headers=guest)
        assert blocked.status_code == 409
        assert blocked.json()["error"]["code"] == "TEAM_CREATION_LIMIT"
        assert "暂停" in blocked.json()["error"]["message"]
    invite = closed.post(
        f"/teams/{created['id']}/invites", json={"email": "guest@example.test"}, headers=owner
    )
    assert invite.status_code == 200
    assert len(closed.get("/teams", headers=guest).json()["teams"]) == 1

    raised = restart("3")
    assert raised.post("/teams", json=NEXT, headers=owner).status_code == 201
    assert len(raised.get("/teams", headers=owner).json()["teams"]) == 3


@pytest.mark.parametrize("legacy", [False, True])
def test_two_instances_compete_for_one_remaining_team(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, legacy: bool
) -> None:
    monkeypatch.setenv(LIMIT, "1")
    url = f"sqlite:///{tmp_path / 'shared.db'}"
    workers = [TestClient(create_app(url, "internal")) for _ in range(2)]
    owner = account(workers[0], "owner@example.test")
    start = Barrier(2)

    def create(index: int) -> int:
        body = {"name": str(index)} if legacy else (FIRST, NEXT)[index]
        start.wait(timeout=5)
        reply = workers[index].post("/teams", headers=owner, json=body)
        if reply.status_code != 201:
            assert reply.json()["error"]["code"] == "TEAM_CREATION_LIMIT"
        return reply.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(create, range(2))) == [201, 409]
    assert len(workers[0].get("/teams", headers=owner).json()["teams"]) == 1
