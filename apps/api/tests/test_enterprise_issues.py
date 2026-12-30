"""Recover a lost operator response without returning the secret again or issuing twice."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings

ISSUER = "https://id.example.test"
OIDC = Oidc(OidcSettings(ISSUER, "test", "local", "https://app.example.test/callback"))
ROOT = "/enterprise/tokens"
ISSUE = ROOT + "/issue-once"
CHECK = ROOT + "/status"
DROP = ROOT + "/revoke-request"
KEY = "test-operator-" * 4
TARGET = {"subject": "operator/42", "request_id": str(uuid4())}
ORDER = {**TARGET, "name": "studio", "expires_in_days": 2}


def auth(value: str) -> dict[str, str]:
    return {"X-Internal-Token": "local", "Authorization": f"Bearer {value}"}


ADMIN = auth(KEY)


def test_delayed_numeric_revocation_keeps_rotated_tokens_on_another_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    url = f"sqlite:///{tmp_path / 'rotation.db'}"
    app = create_app(url, "local", oidc=OIDC)
    _, session, _ = app.state.store.sign_in_identity(
        ISSUER, TARGET["subject"], "one@example.test", True
    )
    me = auth(session)
    first = TestClient(app)
    second = TestClient(create_app(url, "local", oidc=OIDC))
    order = {"subject": TARGET["subject"], "name": "studio"}
    old = first.post(ROOT, headers=ADMIN, json=order).json()
    revoke = {"subject": TARGET["subject"], "token_id": old["id"]}
    assert first.post(ROOT + "/revoke", headers=ADMIN, json=revoke).status_code == 204

    replacement = second.post(ISSUE, headers=ADMIN, json=ORDER).json()
    # The first revocation succeeded, but its response was lost. Retry the original ID.
    assert first.post(ROOT + "/revoke", headers=ADMIN, json=revoke).status_code == 404
    assert second.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "active"
    assert first.get("/me", headers=auth(replacement["token"])).status_code == 200

    # A settings page still shows the token that the operator just rotated out.
    listed = first.get("/me/tokens", headers=me).json()["tokens"][0]
    assert second.post(DROP, headers=ADMIN, json=TARGET).status_code == 204
    personal = second.post("/me/tokens", headers=me, json={"name": "studio"}).json()
    assert first.delete(f"/me/tokens/{listed['id']}", headers=me).status_code == 404
    assert second.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "revoked"
    assert first.get("/me", headers=auth(personal["token"])).status_code == 200
    assert old["id"] < replacement["id"] < personal["id"]


def test_existing_token_ids_survive_upgrade_and_are_not_reissued_after_revoke_all(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    url = f"sqlite:///{tmp_path / 'upgrade.db'}"
    old = create_app(url, "local", oidc=OIDC)
    _, session, _ = old.state.store.sign_in_identity(
        ISSUER, TARGET["subject"], "one@example.test", True
    )
    token = TestClient(old).post("/me/tokens", headers=auth(session), json={"name": "old"}).json()
    with old.state.store.engine.begin() as db:
        db.exec_driver_sql("DROP TABLE IF EXISTS api_token_sequence")
        db.exec_driver_sql("UPDATE api_tokens SET id=41")
    old.state.store.engine.dispose()

    upgraded = create_app(url, "local", oidc=OIDC)
    api = TestClient(upgraded)
    assert api.get("/me/tokens", headers=auth(session)).json()["tokens"][0]["id"] == 41
    assert api.get("/me", headers=auth(token["token"])).status_code == 200
    confirm = {"subject": TARGET["subject"], "scope": "sessions_and_tokens"}
    assert api.post(ROOT + "/revoke-all", headers=ADMIN, json=confirm).status_code == 204
    upgraded.state.store.engine.dispose()

    restarted = TestClient(create_app(url, "local", oidc=OIDC))
    issued = restarted.post(ISSUE, headers=ADMIN, json=ORDER).json()
    assert issued["id"] > 41
    assert restarted.get("/me", headers=auth(issued["token"])).status_code == 200


def test_issue_once_survives_restart_and_revocation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    url = f"sqlite:///{tmp_path / 'old.db'}"
    app = create_app(url, "local", oidc=OIDC)
    _, session, _ = app.state.store.sign_in_identity(
        ISSUER + "/", TARGET["subject"], "one@example.test", True
    )
    before = TestClient(app)
    me = auth(session)
    mine = before.post("/me/tokens", headers=me, json={"name": "studio"}).json()
    with app.state.store.engine.begin() as db:
        db.exec_driver_sql("ALTER TABLE api_tokens DROP COLUMN request_id")
        db.exec_driver_sql("DROP TABLE enterprise_issues")
    app.state.store.engine.dispose()
    app = create_app(url, "local", oidc=OIDC)
    api = TestClient(app)
    assert api.get("/me", headers=auth(mine["token"])).status_code == 200
    assert api.post(CHECK, headers=ADMIN, json=TARGET).status_code == 404
    result = api.post(ISSUE, headers=ADMIN, json=ORDER)
    assert result.status_code == 201 and result.headers["cache-control"] == "no-store"
    made = result.json()
    app.state.store.engine.dispose()
    app = create_app(url, "local", oidc=OIDC)
    api = TestClient(app)
    state = api.post(CHECK, headers=ADMIN, json=TARGET)
    assert state.headers["cache-control"] == "no-store"
    assert state.json() == {"state": "active", "expires_at": made["expires_at"]}
    for request in (ORDER, {**ORDER, "name": "retry"}):
        replay = api.post(ISSUE, headers=ADMIN, json=request)
        assert replay.status_code == 409 and made["token"] not in replay.text
        assert replay.json()["error"]["code"] == "REQUEST_ALREADY_USED"
    assert len(api.get("/me/tokens", headers=me).json()["tokens"]) == 2
    for _ in range(2):
        assert api.post(DROP, headers=ADMIN, json=TARGET).status_code == 204
    assert api.get("/me", headers=auth(made["token"])).status_code == 401
    assert api.get("/me", headers=auth(mine["token"])).status_code == 200
    # Simulate a legacy database that already reused the numeric ID before the upgrade.
    another = api.post(ROOT, headers=ADMIN, json={"subject": TARGET["subject"], "name": "x"}).json()
    assert another["id"] > made["id"]
    with app.state.store.engine.begin() as db:
        db.exec_driver_sql("UPDATE api_tokens SET id=? WHERE id=?", (made["id"], another["id"]))
    assert [t["id"] for t in api.get("/me/tokens", headers=me).json()["tokens"]] == [
        mine["id"],
        made["id"],
    ]
    assert api.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "revoked"
    assert api.post(ISSUE, headers=ADMIN, json=ORDER).status_code == 409
    assert api.post(DROP, headers=ADMIN, json=TARGET).status_code == 204
    assert api.get("/me", headers=auth(another["token"])).status_code == 200


def test_binding_validation_and_expiration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "2")
    monkeypatch.setenv("FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS", "1")
    app = create_app("sqlite://", "local", oidc=OIDC)
    store = app.state.store
    _, login, _ = store.sign_in_identity(ISSUER, TARGET["subject"], "a@example.test", True)
    store.sign_in_identity(ISSUER, "other", "b@example.test", True)
    api = TestClient(app)
    assert api.post(ISSUE, headers=ADMIN, json={**ORDER, "expires_in_days": 3}).status_code == 422
    assert api.post(CHECK, headers=ADMIN, json=TARGET).status_code == 404
    made = api.post(ISSUE, headers=ADMIN, json=ORDER).json()
    for route, body in ((ISSUE, ORDER), (CHECK, TARGET), (DROP, TARGET)):
        for headers in (
            auth(login),
            auth(made["token"]),
            {"Authorization": ADMIN["Authorization"]},
        ):
            assert api.post(route, headers=headers, json=body).status_code == 403
        for invalid in ("", "bad", "a" * 36, "ED1B09FF-3E4F-43F7-A898-491002753F06", None, 10):
            invalid_response = api.post(route, headers=ADMIN, json={**body, "request_id": invalid})
            assert invalid_response.status_code == 422
            assert TARGET["subject"] not in invalid_response.text
        duplicate = (
            '{"subject":"other","subject":"operator/42","request_id":"'
            + TARGET["request_id"]
            + '"}'
        )
        assert (
            api.post(
                route, headers={**ADMIN, "Content-Type": "application/json"}, content=duplicate
            ).status_code
            == 422
        )
        assert api.post(route + "?subject=other", headers=ADMIN, json=body).status_code == 422
        extra = api.post(route, headers=ADMIN, json={**body, "token": made["token"]})
        assert extra.status_code == 422 and made["token"] not in extra.text
    for route in (CHECK, DROP):
        assert (
            api.post(route, headers=ADMIN, json={**TARGET, "subject": "other"}).status_code == 404
        )
    assert api.get("/me", headers=auth(made["token"])).status_code == 200
    with store.engine.begin() as db:
        db.exec_driver_sql("UPDATE api_tokens SET expires_at='2020-01-01 00:00:00'")
    assert api.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "expired"
    other = {**ORDER, "request_id": str(uuid4())}
    assert api.post(ISSUE, headers=ADMIN, json=other).status_code == 201
    confirm = {"subject": TARGET["subject"], "scope": "sessions_and_tokens"}
    assert api.post(ROOT + "/revoke-all", headers=ADMIN, json=confirm).status_code == 204
    assert api.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "revoked"
    assert api.post(ISSUE, headers=ADMIN, json=other).status_code == 409


@pytest.mark.filterwarnings("error::pydantic.warnings.UnsupportedFieldAttributeWarning")
@pytest.mark.parametrize("instances", [1, 2], ids=["cold-instance", "ready-replicas"])
def test_parallel_submissions_issue_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, instances: int
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    url = f"sqlite:///{tmp_path / 'parallel.db'}"
    app = create_app(url, "local", oidc=OIDC)
    _, session, _ = app.state.store.sign_in_identity(
        ISSUER, TARGET["subject"], "one@example.test", True
    )
    clients = [TestClient(app)]
    if instances == 2:
        clients.append(TestClient(create_app(url, "local", oidc=OIDC)))
        # Unlike separate Uvicorn workers, TestClient threads share Python's warning filters.
        # Follow the deployment readiness check so FastAPI builds each app's routes in turn.
        for client in clients:
            ready = client.get("/ready", headers={"X-Internal-Token": "local"})
            assert ready.status_code == 200 and ready.json() == {"status": "ok"}
    gate = Barrier(4)

    def submit(index: int) -> int:
        gate.wait(timeout=5)
        return clients[index % instances].post(ISSUE, headers=ADMIN, json=ORDER).status_code

    with ThreadPoolExecutor(max_workers=4) as workers:
        assert sorted(workers.map(submit, range(4))) == [201, 409, 409, 409]
    assert len(clients[0].get("/me/tokens", headers=auth(session)).json()["tokens"]) == 1


def test_capacity_rolls_back_receipt_and_replay_precedes_capacity_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_PER_USER", "1")
    app = create_app("sqlite://", "local", oidc=OIDC)
    _, session, _ = app.state.store.sign_in_identity(
        ISSUER, TARGET["subject"], "a@example.test", True
    )
    api = TestClient(app)
    mine = api.post("/me/tokens", headers=auth(session), json={"name": "mine"}).json()
    first = api.post(ISSUE, headers=ADMIN, json=ORDER)
    assert first.status_code == 409 and first.json()["error"]["code"] == "TOO_MANY_TOKENS"
    assert api.post(CHECK, headers=ADMIN, json=TARGET).status_code == 404
    assert api.delete(f"/me/tokens/{mine['id']}", headers=auth(session)).status_code == 204
    second = api.post(ISSUE, headers=ADMIN, json=ORDER)
    assert second.status_code == 201
    replay = api.post(ISSUE, headers=ADMIN, json=ORDER)
    assert replay.status_code == 409 and replay.json()["error"]["code"] == "REQUEST_ALREADY_USED"
    assert api.delete(f"/me/tokens/{second.json()['id']}", headers=auth(session)).status_code == 204
    assert api.post(CHECK, headers=ADMIN, json=TARGET).json()["state"] == "revoked"
    assert api.post(ISSUE, headers=ADMIN, json=ORDER).status_code == 409
