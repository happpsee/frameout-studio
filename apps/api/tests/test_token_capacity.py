"""Only active personal tokens count, including concurrent issues by different workers."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from frameout_api import api_tokens
from frameout_api.api_tokens import ApiTokens
from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings
from frameout_api.store import Store, StoreError

LIMIT = "FRAMEOUT_PAT_MAX_PER_USER"
PERSONAL = "/me/tokens"
ENTERPRISE = "/enterprise/tokens"
ISSUER = "https://id.example"
OPERATOR = "operator-" * 5


def auth(token: str) -> dict[str, str]:
    return {"X-Internal-Token": "internal", "Authorization": f"Bearer {token}"}


def test_a_token_releases_its_slot_at_expiry_without_removing_its_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(LIMIT, " ")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    monkeypatch.setattr(api_tokens, "_now", lambda: now)
    store = Store("sqlite://")
    tokens = ApiTokens(store.session)
    user, _ = store.register("alice@example.org", "test-only")
    expiring, _ = tokens.create(user.id, "expiring", 1)
    for i in range(19):
        tokens.create(user.id, str(i))
    now += timedelta(days=1, microseconds=-1)
    with pytest.raises(StoreError) as error:
        tokens.create(user.id, "too early")
    assert error.value.status == 409 and error.value.code == "TOO_MANY_TOKENS"
    now += timedelta(microseconds=1)
    tokens.create(user.id, "replacement")
    listed = tokens.of(user.id)
    assert len(listed) == 21 and listed[0].id == expiring.id
    with pytest.raises(StoreError, match="20"):
        tokens.create(user.id, "still full")


def test_the_last_slot_cannot_be_claimed_by_two_workers(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv(LIMIT, raising=False)
    db = f"sqlite:///{tmp_path / 'shared.db'}"
    stores = [Store(db), Store(db)]
    user, _ = stores[0].register("alice@example.org", "test-only")
    workers = [ApiTokens(store.session) for store in stores]
    for i in range(19):
        workers[0].create(user.id, str(i))

    # Line up both independent connections at their first write, before either gets the lock.
    # An unprotected SELECT followed by INSERT will already have counted 19 in both workers.
    ready = Barrier(2, timeout=5)

    def issue(i: int) -> int:
        waiting = True

        def before_write(_conn: object, _cursor: object, statement: str, *_: object) -> None:
            nonlocal waiting
            if waiting and not statement.startswith("SELECT"):
                waiting = False
                ready.wait()

        event.listen(stores[i].engine, "before_cursor_execute", before_write)
        try:
            workers[i].create(user.id, "claim")
            return 201
        except StoreError as error:
            assert error.code == "TOO_MANY_TOKENS"
            return error.status
        finally:
            event.remove(stores[i].engine, "before_cursor_execute", before_write)

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(issue, [0, 1])) == [201, 409]
    assert len(workers[0].of(user.id)) == 20


def test_reducing_the_cap_preserves_credentials_and_both_issuers_share_one_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db = f"sqlite:///{tmp_path / 'account.db'}"
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", OPERATOR)
    monkeypatch.setenv(LIMIT, "20")
    oidc = Oidc(OidcSettings(ISSUER, "web", "test-secret", "https://app.example/callback"))
    original = create_app(db, "internal", oidc=oidc)
    link = original.state.store.sign_in_identity
    me = auth(link(ISSUER, "alice", "alice@example.org", True)[1])
    other = auth(link(ISSUER, "bob", "bob@example.org", True)[1])
    operator = auth(OPERATOR)
    issue = {"name": "agent", "subject": "alice"}
    old = TestClient(original)
    personal = old.post(PERSONAL, headers=me, json={"name": "mine"}).json()
    enterprise = old.post(ENTERPRISE, headers=operator, json=issue).json()
    original.state.store.engine.dispose()

    monkeypatch.setenv(LIMIT, " 01 ")
    client = TestClient(create_app(db, "internal", oidc=oidc))
    for token in [personal, enterprise]:
        assert client.get("/me", headers=auth(token["token"])).status_code == 200
    assert client.post(PERSONAL, headers=other, json={"name": "mine"}).status_code == 201
    for path, headers, body in [(PERSONAL, me, {"name": "mine"}), (ENTERPRISE, operator, issue)]:
        blocked = client.post(path, headers=headers, json=body)
        assert blocked.status_code == 409
        assert blocked.json()["error"]["code"] == "TOO_MANY_TOKENS"
        assert "1" in blocked.json()["error"]["message"]
    assert client.delete(f"{PERSONAL}/{personal['id']}", headers=me).status_code == 204
    assert client.post(PERSONAL, headers=me, json={"name": "mine"}).status_code == 409
    assert client.delete(f"{PERSONAL}/{enterprise['id']}", headers=me).status_code == 204
    assert client.post(PERSONAL, headers=me, json={"name": "mine"}).status_code == 201
    assert client.post(ENTERPRISE, headers=operator, json=issue).status_code == 409


@pytest.mark.parametrize("value", ["0", "-1", "+1", "1.1", "1e1", "21", "１", "private-value"])
def test_bad_cap_stops_startup_without_echoing_it(
    value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(LIMIT, value)
    with pytest.raises(ValueError, match=LIMIT) as error:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(error.value)


@pytest.mark.parametrize("configured,expected", [("", 20), ("3", 3)])
def test_list_includes_policy_and_server_time_even_when_creation_is_disabled(
    monkeypatch: pytest.MonkeyPatch, configured: str, expected: int
) -> None:
    monkeypatch.setenv(LIMIT, configured)
    monkeypatch.setenv("FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS", "1")
    now = datetime(2026, 2, 3, 12, 30, tzinfo=UTC)
    monkeypatch.setattr(api_tokens, "_now", lambda: now)
    app = create_app("sqlite://", "internal")
    me = auth(app.state.store.register("producer@example.org", "test-only")[1])
    response = TestClient(app).get(PERSONAL, headers=me)
    assert response.status_code == 200
    listing = response.json()
    assert listing["tokens"] == [] and listing["can_create"] is False
    assert listing["max_tokens"] == expected
    assert datetime.fromisoformat(listing["server_time"]) == now
