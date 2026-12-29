"""Both issuance paths must enforce the same policy. No real clock delays or external OIDC."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from frameout_api import api_tokens
from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings

INTERNAL = {"X-Internal-Token": "internal"}
ISSUER = "https://id.example"
OPERATOR = "operator-" * 5
OIDC = Oidc(OidcSettings(ISSUER, "web", "test-secret", "https://app.example/callback"))
PATH = "/me/tokens"


def auth(token: str) -> dict[str, str]:
    return {**INTERNAL, "Authorization": f"Bearer {token}"}


def test_self_service_expiry_is_enforced_at_the_boundary(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "30")
    now = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    monkeypatch.setattr(api_tokens, "_now", lambda: now)
    app = create_app("sqlite://", "internal")
    me = auth(app.state.store.register("demo@example.com", "test-only")[1])
    api = TestClient(app)
    assert api.get(PATH, headers=me).json()["max_days"] == 30
    made = api.post(PATH, headers=me, json={"name": "pipeline", "expires_in_days": 7})
    assert made.status_code == 201
    assert made.headers["cache-control"] == "no-store"
    reply = made.json()
    assert datetime.fromisoformat(reply["expires_at"]) == now + timedelta(days=7)
    pat = auth(reply["token"])
    now += timedelta(days=7, microseconds=-1)
    assert api.get("/me", headers=pat).status_code == 200
    last_used = api.get(PATH, headers=me).json()["tokens"][0]["used_at"]
    now += timedelta(microseconds=1)
    assert api.get("/me", headers=pat).status_code == 401
    listed = api.get(PATH, headers=me).json()["tokens"][0]
    assert listed["expires_at"] == reply["expires_at"] and listed["used_at"] == last_used
    assert "token" not in listed
    assert api.delete(f"{PATH}/{reply['id']}", headers=me).status_code == 204


def test_both_issuers_apply_the_cap_and_reject_invalid_days(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "10")
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", OPERATOR)
    now = datetime.now(UTC)
    monkeypatch.setattr(api_tokens, "_now", lambda: now)
    app = create_app("sqlite://", "internal", oidc=OIDC)
    _, login, _ = app.state.store.sign_in_identity(ISSUER, "alice", "alice@example.org", True)
    api = TestClient(app)
    issued: list[str] = []
    for path, headers, values in [
        (PATH, auth(login), {"name": "personal"}),
        ("/enterprise/tokens", auth(OPERATOR), {"name": "enterprise", "subject": "alice"}),
    ]:
        for bad in (0, -1, 2.5, True, "3", 11):
            invalid = {**values, "expires_in_days": bad}
            assert api.post(path, headers=headers, json=invalid).status_code == 422
        for days in [None, 2, 10, "default"]:
            body = values if days == "default" else {**values, "expires_in_days": days}
            result = api.post(path, headers=headers, json=body)
            assert result.status_code == 201
            made = result.json()
            issued.append(made["token"])
            duration = days if isinstance(days, int) else 10
            assert datetime.fromisoformat(made["expires_at"]) == now + timedelta(days=duration)
    assert len(api.get(PATH, headers=auth(login)).json()["tokens"]) == len(issued)
    now += timedelta(days=10)
    for token in issued:
        expired = api.get("/me", headers=auth(token))
        assert expired.status_code == 401
        assert expired.json()["error"]["code"] == "TOKEN_EXPIRED"


def test_old_database_and_new_policy_changes_do_not_retime_tokens(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db = "sqlite:///" + str(tmp_path / "old.db")
    monkeypatch.delenv("FRAMEOUT_PAT_MAX_DAYS", raising=False)
    old = create_app(db, "internal")
    me = auth(old.state.store.register("demo@example.com", "test-only")[1])
    forever = TestClient(old).post(PATH, headers=me, json={"name": "old"}).json()
    assert forever["expires_at"] is None
    with old.state.store.engine.begin() as connection:
        connection.execute(text("ALTER TABLE api_tokens DROP COLUMN expires_at"))
    old.state.store.engine.dispose()

    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "5")
    api = TestClient(create_app(db, "internal"))
    assert api.get("/me", headers=auth(forever["token"])).status_code == 200
    assert api.get(PATH, headers=me).json()["tokens"][0]["expires_at"] is None
    limited = api.post(PATH, headers=me, json={"name": "new"}).json()

    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "")
    api = TestClient(create_app(db, "internal"))
    listing = api.get(PATH, headers=me).json()
    assert listing["max_days"] is None
    assert listing["tokens"][1]["expires_at"] == limited["expires_at"]
    optional = api.post(PATH, headers=me, json={"name": "one day", "expires_in_days": 1})
    assert optional.json()["expires_at"] is not None


@pytest.mark.parametrize("value", ["0", "-1", "one", "2.5", "999999999"])
def test_invalid_limit_never_silently_disables_expiry(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", value)
    with pytest.raises(ValueError, match="FRAMEOUT_PAT_MAX_DAYS"):
        create_app("sqlite://", "internal")
