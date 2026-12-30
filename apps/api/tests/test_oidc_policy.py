from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.oidc import oidc_from_env

INTERNAL = {"X-Internal-Token": "internal"}
SETTINGS = {
    "FRAMEOUT_OIDC_ISSUER": "https://id.example.test/film",
    "FRAMEOUT_OIDC_CLIENT_ID": "studio",
    "FRAMEOUT_OIDC_CLIENT_SECRET": "local-fixture",
    "FRAMEOUT_PUBLIC_URL": "https://film.example.test",
}


def test_disable_registration_without_oidc_and_reopen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    key = "FRAMEOUT_DISABLE_REGISTRATION"
    for setting in [
        *SETTINGS,
        "FRAMEOUT_OIDC_ONLY",
        "FRAMEOUT_OIDC_DISABLE_PASSWORD",
        "FRAMEOUT_SMTP_HOST",
    ]:
        monkeypatch.delenv(setting, raising=False)
    database = f"sqlite:///{tmp_path / 'members.db'}"
    owner = {"email": "owner@example.test", "password": "example-password"}
    invited = {**owner, "email": "new@example.test"}

    def client() -> TestClient:
        return TestClient(create_app(database, "internal"), headers=INTERNAL)

    monkeypatch.setenv("FRAMEOUT_TEAM_MEMBER_LIMIT", "2")
    monkeypatch.setenv(key, "")
    with client() as opened:
        assert opened.get("/oidc/config").json()["only"] is False
        signed = opened.post("/accounts", json=owner)
        assert signed.status_code == 201
        session = {"Authorization": "Bearer " + signed.json()["token"]}
        team = opened.post("/teams", headers=session, json={"name": "剪辑"}).json()
        path = f"/teams/{team['id']}/invites"
        assert (
            opened.post(path, headers=session, json={"email": invited["email"]}).status_code == 200
        )

    monkeypatch.setenv(key, "1")
    with client() as closed:
        assert closed.get("/oidc/config").json() == {
            "enabled": False,
            "name": "",
            "only": True,
            "password_disabled": False,
        }
        for credentials in [owner, invited]:
            rejected = closed.post("/accounts", json=credentials)
            assert rejected.status_code == 403
            error = rejected.json()["error"]
            assert error["code"] == "REGISTRATION_DISABLED"
            assert "已有账号" in error["message"] and "登录" in error["message"]
        assert closed.get("/me", headers=session).status_code == 200
        assert closed.post("/sessions", json=owner).status_code == 200
        assert closed.post("/sessions", json=invited).status_code == 401

    monkeypatch.setenv(key, "0")
    with client() as restored:
        assert restored.get("/oidc/config").json()["only"] is False
        signed = restored.post("/accounts", json=invited)
        assert signed.status_code == 201
        member = {"Authorization": "Bearer " + signed.json()["token"]}
        assert restored.get("/teams", headers=member).json()["teams"][0]["id"] == team["id"]


@pytest.mark.parametrize("value", ["true", " 1 ", "01", "2", "private-value"])
def test_invalid_registration_flag_stops_startup(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    key = "FRAMEOUT_DISABLE_REGISTRATION"
    monkeypatch.setenv(key, value)
    with pytest.raises(ValueError, match=key) as err:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(err.value)


def test_operator_can_require_sso_for_existing_accounts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    database = f"sqlite:///{tmp_path / 'accounts.db'}"
    creds = {"email": "person@example.test", "password": "example-password"}

    def client() -> TestClient:
        return TestClient(create_app(database, "internal"), headers=INTERNAL)

    with client() as local:
        signed = local.post("/accounts", json=creds)
        assert signed.status_code == 201
        session = {"Authorization": "Bearer " + signed.json()["token"]}

    for key, value in SETTINGS.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("FRAMEOUT_OIDC_ONLY", "1")
    with client() as signup_off:
        assert signup_off.post("/accounts", json=creds).status_code == 403
        assert signup_off.post("/sessions", json=creds).status_code == 200

    monkeypatch.delenv("FRAMEOUT_OIDC_ONLY")
    monkeypatch.setenv("FRAMEOUT_OIDC_DISABLE_PASSWORD", "1")
    monkeypatch.setenv("FRAMEOUT_DISABLE_REGISTRATION", "1")
    with client() as strict:
        config = strict.get("/oidc/config").json()
        assert config["enabled"] and config["only"] and config["password_disabled"]
        assert "local-fixture" not in str(config)
        for path in ("/accounts", "/sessions"):
            blocked = strict.post(path, json=creds)
            assert blocked.status_code == 403
            assert blocked.json()["error"]["code"] == "OIDC_ONLY"
        assert strict.get("/me", headers=session).status_code == 200

    monkeypatch.setenv("FRAMEOUT_OIDC_DISABLE_PASSWORD", "0")
    with client() as restored:
        assert restored.post("/sessions", json=creds).status_code == 200
        assert (
            restored.post("/accounts", json=creds).json()["error"]["code"]
            == "REGISTRATION_DISABLED"
        )


@pytest.mark.parametrize("flag", ["FRAMEOUT_OIDC_ONLY", "FRAMEOUT_OIDC_DISABLE_PASSWORD"])
def test_restricted_sign_in_requires_valid_configuration(flag: str) -> None:
    assert oidc_from_env({flag: "0"}) is None
    for key in SETTINGS:
        with pytest.raises(ValueError, match="FRAMEOUT_OIDC"):
            oidc_from_env({**SETTINGS, flag: "1", key: ""})
    with pytest.raises(ValueError, match=flag):
        oidc_from_env({**SETTINGS, flag: "true"})
