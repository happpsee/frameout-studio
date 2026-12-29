"""An account service may cap password and SSO sign-ins without shortening personal tokens."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from frameout_api import store
from frameout_api.main import create_app

POLICY = "FRAMEOUT_SESSION_MINUTES"
INTERNAL = {"X-Internal-Token": "internal"}
ACCOUNT = {"email": "alice@example.test", "password": "test-password"}


def auth(token: str) -> dict[str, str]:
    return {**INTERNAL, "Authorization": f"Bearer {token}"}


def test_expiry_has_a_fixed_boundary_for_registration_password_and_sso(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(POLICY, " 0480 ")
    app = create_app("sqlite://", "internal")
    api = TestClient(app)
    start = datetime(2026, 12, 31, 21, 15, tzinfo=UTC)
    with patch.object(store, "datetime", wraps=datetime) as clock:
        clock.now.return_value = start
        registration = api.post("/accounts", json=ACCOUNT, headers=INTERNAL).json()["token"]
        login = api.post("/sessions", json=ACCOUNT, headers=INTERNAL).json()["token"]
        _, sso, _ = app.state.store.sign_in_identity(
            "https://id.example.test", "staff-1", ACCOUNT["email"], True
        )
        pat = api.post("/me/tokens", json={"name": "pipeline"}, headers=auth(login)).json()["token"]
        end = start + timedelta(hours=8)
        clock.now.return_value = end - timedelta(microseconds=1)
        for session in (registration, login, sso):
            assert api.get("/me", headers=auth(session)).status_code == 200
        clock.now.return_value = end
        for session in (registration, login, sso):
            response = api.get("/me", headers=auth(session))
            assert response.status_code == 401
            assert response.json()["error"]["code"] == "SIGNED_OUT"
        assert api.get("/me", headers=auth(pat)).status_code == 200


def test_restart_changes_future_sessions_only(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db = f"sqlite:///{tmp_path / 'sessions.db'}"
    start = datetime(2026, 4, 1, tzinfo=UTC)
    with patch.object(store, "datetime", wraps=datetime) as clock:
        clock.now.return_value = start
        monkeypatch.delenv(POLICY, raising=False)
        old = create_app(db, "internal")
        original = auth(old.state.store.register(ACCOUNT["email"], ACCOUNT["password"])[1])
        old.state.store.engine.dispose()

        monkeypatch.setenv(POLICY, "1")
        new = create_app(db, "internal")
        short = auth(new.state.store.login(ACCOUNT["email"], ACCOUNT["password"])[1])
        new.state.store.engine.dispose()

        monkeypatch.setenv(POLICY, "")
        api = TestClient(create_app(db, "internal"))
        default = auth(api.post("/sessions", json=ACCOUNT, headers=INTERNAL).json()["token"])
        clock.now.return_value = start + timedelta(minutes=1)
        assert api.get("/me", headers=short).status_code == 401
        clock.now.return_value = start + timedelta(days=30, microseconds=-1)
        for headers in (original, default):
            assert api.get("/me", headers=headers).status_code == 200
        clock.now.return_value = start + timedelta(days=30)
        for headers in (original, default):
            assert api.get("/me", headers=headers).status_code == 401


@pytest.mark.parametrize("value", ["0", "-1", "1.5", "+9", "1e2", "７", "43201", "private-value"])
def test_invalid_lifetime_is_rejected_before_startup(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv(POLICY, value)
    with pytest.raises(ValueError, match=POLICY) as failure:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(failure.value)
