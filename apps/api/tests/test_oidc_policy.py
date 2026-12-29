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


@pytest.mark.parametrize("flag", ["FRAMEOUT_OIDC_ONLY", "FRAMEOUT_OIDC_DISABLE_PASSWORD"])
def test_restricted_sign_in_requires_valid_configuration(flag: str) -> None:
    assert oidc_from_env({flag: "0"}) is None
    for key in SETTINGS:
        with pytest.raises(ValueError, match="FRAMEOUT_OIDC"):
            oidc_from_env({**SETTINGS, flag: "1", key: ""})
    with pytest.raises(ValueError, match=flag):
        oidc_from_env({**SETTINGS, flag: "true"})
