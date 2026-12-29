import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.oidc import Oidc, OidcSettings

ISSUER = "https://identity.example"
OIDC = Oidc(OidcSettings(ISSUER, "web", "client-secret", "https://app.example/callback"))
KEY = "0123456789abcdef" * 4
INTERNAL = {"X-Internal-Token": "internal"}
ADMIN = {**INTERNAL, "Authorization": f"Bearer {KEY}"}
PATH = "/enterprise/tokens"
ISSUE = {"subject": "team/42", "name": "自动剪辑"}


def test_provisioning_requires_separate_operator_and_oidc(monkeypatch: pytest.MonkeyPatch) -> None:
    for value in ["", "short", "fo_pat_" + KEY, "internal"]:
        monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", value)
        api = TestClient(create_app("sqlite://", "internal", oidc=OIDC))
        assert api.post(PATH, headers=ADMIN, json=ISSUE).status_code == 404
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    monkeypatch.delenv("FRAMEOUT_OIDC_ISSUER", raising=False)
    api = TestClient(create_app("sqlite://", "internal"))
    assert api.post(PATH, headers=ADMIN, json=ISSUE).status_code == 404


def test_enterprise_personal_token_lifecycle(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    app = create_app("sqlite://", "internal", oidc=OIDC)
    api = TestClient(app)
    link = app.state.store.sign_in_identity
    link("https://elsewhere.example", "team/42", "charlie@other.org", True)
    assert api.post(PATH, headers=ADMIN, json=ISSUE).status_code == 404
    alice, session, _ = link(ISSUER + "/", "team/42", "alice@example.org", True)
    link(ISSUER, "team/43", "bob@example.org", True)
    me = {**INTERNAL, "Authorization": f"Bearer {session}"}
    for headers in [INTERNAL, me, {"Authorization": f"Bearer {KEY}"}]:
        assert api.post(PATH, headers=headers, json=ISSUE).status_code == 403
    assert api.post(PATH, headers=ADMIN, json={**ISSUE, "issuer": ISSUER}).status_code == 422
    made = api.post(PATH, headers=ADMIN, json=ISSUE)
    assert made.status_code == 201 and made.headers["cache-control"] == "no-store"
    pat = {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}
    assert api.get("/me", headers=pat).json()["id"] == alice.id
    assert api.post(PATH, headers=pat, json=ISSUE).status_code == 403
    listed = api.get("/me/tokens", headers=me).json()["tokens"]
    assert len(listed) == 1 and "token" not in listed[0]
    revoke = {"subject": "team/43", "token_id": made.json()["id"]}
    assert api.post(PATH + "/revoke", headers=ADMIN, json=revoke).status_code == 404
    revoke["subject"] = ISSUE["subject"]
    assert api.post(PATH + "/revoke", headers=pat, json=revoke).status_code == 403
    assert api.post(PATH + "/revoke", headers=ADMIN, json=revoke).status_code == 204
    assert api.get("/me", headers=pat).status_code == 401
