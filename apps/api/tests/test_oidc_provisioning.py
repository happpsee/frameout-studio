"""Closing OIDC provisioning must not change identity linking or password policy."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from test_oidc import INTERNAL, ISSUER, FakeIssuer, start

from frameout_api.main import create_app
from frameout_api.oidc import Oidc, oidc_from_env
from frameout_api.store import Identity, Login, PendingSignIn, Store, User
from frameout_api.teams import Invite

FLAG = "FRAMEOUT_OIDC_DISABLE_PROVISIONING"
SETTINGS = {
    "FRAMEOUT_OIDC_ISSUER": ISSUER,
    "FRAMEOUT_OIDC_CLIENT_ID": "frameout",
    "FRAMEOUT_OIDC_CLIENT_SECRET": "only-a-fixture",
    "FRAMEOUT_PUBLIC_URL": "https://studio.example.test",
}
CREDENTIALS = {"email": "amy@example.test", "password": "example-password"}


def provider(fake: FakeIssuer, flag: str, **extra: str) -> Oidc:
    settings = oidc_from_env({**SETTINGS, FLAG: flag, **extra})
    assert settings
    return Oidc(settings, adapter=fake)


def counts(store: Store) -> list[int]:
    with store.session() as db:
        return [
            db.scalar(select(func.count()).select_from(model)) or 0
            for model in (User, Identity, Login, Invite, PendingSignIn)
        ]


def test_policy_requires_a_complete_configuration_without_disclosing_inputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for flag in ("", "0"):
        assert oidc_from_env({FLAG: flag}) is None
    for invalid in ("true", "01", " 1 ", "-1", "private-test-value"):
        with pytest.raises(ValueError, match=FLAG) as error:
            oidc_from_env({**SETTINGS, FLAG: invalid})
        assert "private-test-value" not in str(error.value)
    for key in SETTINGS:
        with pytest.raises(ValueError, match="FRAMEOUT_OIDC"):
            oidc_from_env({**SETTINGS, FLAG: "1", key: " "})
    for key, value in SETTINGS.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv(FLAG, "1")
    with TestClient(create_app("sqlite://", "internal"), headers=INTERNAL) as api:
        assert api.get("/oidc/config").json() == {
            "enabled": True,
            "name": "",
            "only": False,
            "password_disabled": False,
            "provisioning_disabled": True,
        }


def test_paused_new_identity_keeps_invitation_and_state_is_one_use_even_when_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    database = f"sqlite:///{tmp_path / 'pending.db'}"
    fake = FakeIssuer()
    app = create_app(database, "internal", oidc=provider(fake, "1"))
    invited = "director@example.test"
    with TestClient(app, headers=INTERNAL) as api:
        # This switch alone does not disable email/password registration or sign-in.
        owner = api.post("/accounts", json=CREDENTIALS)
        assert owner.status_code == 201
        session = {"Authorization": "Bearer " + owner.json()["token"]}
        team = api.post("/teams", headers=session, json={"name": "潮汐"}).json()
        path = f"/teams/{team['id']}/invites"
        assert api.post(path, headers=session, json={"email": invited}).status_code == 200
        assert counts(app.state.store) == [1, 0, 1, 1, 0]
        for verified in (True, False):
            state = start(api, fake, sub="new", email=invited, email_verified=verified)
            callback = {"state": state, "code": "c"}
            rejected = api.post("/oidc/callback", json=callback)
            assert rejected.status_code == 403
            assert rejected.json()["error"]["code"] == "OIDC_PROVISIONING_DISABLED"
            assert invited not in rejected.text
            assert counts(app.state.store) == [1, 0, 1, 1, 0]
            assert api.post("/oidc/callback", json=callback).status_code == 400
        assert api.post("/sessions", json=CREDENTIALS).status_code == 200

    monkeypatch.setenv("FRAMEOUT_DISABLE_REGISTRATION", "1")
    reopened = create_app(database, "internal", oidc=provider(fake, "0"))
    with TestClient(reopened, headers=INTERNAL) as api:
        config = api.get("/oidc/config").json()
        assert config["only"] and "provisioning_disabled" not in config
        assert api.post("/accounts", json=CREDENTIALS).status_code == 403
        state = start(api, fake, sub="new", email=invited, email_verified=True)
        signed = api.post("/oidc/callback", json={"state": state, "code": "c"})
        assert signed.status_code == 200
        member = {"Authorization": "Bearer " + signed.json()["token"]}
        assert api.get("/teams", headers=member).json()["teams"][0]["id"] == team["id"]
        assert counts(reopened.state.store) == [2, 1, 3, 0, 0]


def test_paused_provisioning_keeps_verified_linking_and_bound_sign_ins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = f"sqlite:///{tmp_path / 'existing.db'}"
    fake = FakeIssuer()
    with TestClient(create_app(database, "internal"), headers=INTERNAL) as before:
        original = before.post("/accounts", json=CREDENTIALS).json()
        session = {"Authorization": "Bearer " + original["token"]}
    monkeypatch.setenv("FRAMEOUT_DISABLE_REGISTRATION", "1")
    strict = provider(fake, "1", FRAMEOUT_OIDC_DISABLE_PASSWORD="1")
    app = create_app(database, "internal", oidc=strict)
    with TestClient(app, headers=INTERNAL) as api:
        config = api.get("/oidc/config").json()
        assert config["only"] and config["password_disabled"] and config["provisioning_disabled"]
        assert api.get("/me", headers=session).status_code == 200
        assert api.post("/accounts", json=CREDENTIALS).status_code == 403
        assert api.post("/sessions", json=CREDENTIALS).status_code == 403
        # A string "true" is not a verified-email claim.
        for unverified in (False, "true"):
            state = start(api, fake, sub="amy", email="AMY@example.test", email_verified=unverified)
            rejected = api.post("/oidc/callback", json={"state": state, "code": "c"})
            assert rejected.status_code == 409 and rejected.json()["error"]["code"] == "EMAIL_TAKEN"
        assert counts(app.state.store) == [1, 0, 1, 0, 0]
        for email, verified in (("AMY@example.test", True), ("new-email@example.test", False)):
            state = start(api, fake, sub="amy", email=email, email_verified=verified)
            signed = api.post("/oidc/callback", json={"state": state, "code": "c"})
            assert signed.status_code == 200
            assert signed.json()["account"]["id"] == original["account"]["id"]
        assert counts(app.state.store) == [1, 1, 3, 0, 0]
