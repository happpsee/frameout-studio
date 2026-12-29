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
ALL = PATH + "/revoke-all"
CONFIRM = {"subject": ISSUE["subject"], "scope": "sessions_and_tokens"}


def test_provisioning_requires_separate_operator_and_oidc(monkeypatch: pytest.MonkeyPatch) -> None:
    for value in ["", "short", "fo_pat_" + KEY, "internal"]:
        monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", value)
        api = TestClient(create_app("sqlite://", "internal", oidc=OIDC))
        assert api.post(PATH, headers=ADMIN, json=ISSUE).status_code == 404
        assert api.post(ALL, headers=ADMIN, json=CONFIRM).status_code == 404
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    reused = TestClient(create_app("sqlite://", KEY, oidc=OIDC))
    assert (
        reused.post(ALL, headers={**ADMIN, "X-Internal-Token": KEY}, json=CONFIRM).status_code
        == 404
    )
    monkeypatch.delenv("FRAMEOUT_OIDC_ISSUER", raising=False)
    api = TestClient(create_app("sqlite://", "internal"))
    assert api.post(PATH, headers=ADMIN, json=ISSUE).status_code == 404
    assert api.post(ALL, headers=ADMIN, json=CONFIRM).status_code == 404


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
    assert api.get("/me", headers=me).status_code == 200


def bearer(value: str) -> dict[str, str]:
    return {**INTERNAL, "Authorization": f"Bearer {value}"}


def test_revoke_all_only_for_the_bound_account(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    app = create_app("sqlite://", "internal", oidc=OIDC)
    api = TestClient(app)
    store = app.state.store
    alice, password = store.register("alice@example.org", "test-only")
    _, signed_in, _ = store.sign_in_identity(ISSUER + "/", "team/42", alice.email, True)
    _, other, _ = store.sign_in_identity(ISSUER, "team/43", "bob@example.org", True)
    _, elsewhere, _ = store.sign_in_identity(
        "https://other.example", "team/42", "else@example.org", True
    )
    store.top_up(alice.email, 1200, "test")
    hold = store.hold(alice.id, 200, "pending")

    def personal(session: str) -> str:
        return str(
            api.post("/me/tokens", headers=bearer(session), json={"name": "mine"}).json()["token"]
        )

    mine, theirs = personal(password), personal(other)
    issued = api.post(PATH, headers=ADMIN, json=ISSUE).json()["token"]
    credentials = [password, signed_in, mine, issued]
    for value in credentials:
        assert api.get("/me", headers=bearer(value)).status_code == 200
    for headers in [INTERNAL, bearer(signed_in), bearer(mine), {"Authorization": f"Bearer {KEY}"}]:
        assert api.post(ALL, headers=headers, json=CONFIRM).status_code == 403
    for _ in range(2):
        result = api.post(ALL, headers=ADMIN, json=CONFIRM)
        assert result.status_code == 204 and not result.content
        assert result.headers["cache-control"] == "no-store"
    for value in credentials:
        assert api.get("/me", headers=bearer(value)).status_code == 401
    for value in (other, theirs, elsewhere):
        assert api.get("/me", headers=bearer(value)).status_code == 200
    assert store.balance(alice.id) == 1000
    assert store.settle(hold.id, 150) == 1050
    _, fresh, created = store.sign_in_identity(ISSUER + "/", "team/42", alice.email, True)
    assert not created and api.get("/me", headers=bearer(fresh)).json()["id"] == alice.id
    assert api.get("/me/tokens", headers=bearer(fresh)).json()["tokens"] == []
    assert store.login(alice.email, "test-only")[0].id == alice.id


def test_revoke_all_rejects_ambiguous_requests_without_echo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    app = create_app("sqlite://", "internal", oidc=OIDC)
    api = TestClient(app)
    link = app.state.store.sign_in_identity
    _, login, _ = link(ISSUER, "team/42", "alice@example.org", True)
    pat = api.post(PATH, headers=ADMIN, json=ISSUE).json()["token"]
    for payload in [
        {"subject": "team/42"},
        {"subject": "team/42", "token_id": 1},
        {**CONFIRM, "token_id": 1},
        {**CONFIRM, "issuer": ISSUER},
        {**CONFIRM, "token": pat},
        {**CONFIRM, "scope": "tokens"},
        {**CONFIRM, "scope": True},
        *(
            {**CONFIRM, "subject": sub}
            for sub in [
                None,
                0,
                False,
                ["team/42"],
                "",
                " ",
                " team/42",
                "team/42\n",
                "bad\0sub",
                "x" * 256,
            ]
        ),
    ]:
        invalid = api.post(ALL, headers=ADMIN, json=payload)
        assert invalid.status_code == 422
        assert pat not in invalid.text and KEY not in invalid.text and "team/42" not in invalid.text
    duplicate = '{"subject":"someone","subject":"team/42","scope":"sessions_and_tokens"}'
    assert (
        api.post(
            ALL, headers={**ADMIN, "Content-Type": "application/json"}, content=duplicate
        ).status_code
        == 422
    )
    assert api.post(ALL + "?token_id=1", headers=ADMIN, json=CONFIRM).status_code == 422
    assert api.post(PATH + "/revoke", headers=ADMIN, json=CONFIRM).status_code == 422
    assert api.post(ALL, headers=ADMIN, json={**CONFIRM, "subject": "unknown"}).status_code == 404
    _, second, _ = link(ISSUER + "/", "team/42", "bob@example.org", True)
    assert api.post(ALL, headers=ADMIN, json=CONFIRM).status_code == 404
    for value in [login, pat, second]:
        assert api.get("/me", headers=bearer(value)).status_code == 200


def test_bulk_revocation_rolls_back_both_deletions(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    app = create_app("sqlite://", "internal", oidc=OIDC)
    api = TestClient(app, raise_server_exceptions=False)
    store = app.state.store
    _, session, _ = store.sign_in_identity(ISSUER, "team/42", "alice@example.org", True)
    pat = api.post(PATH, headers=ADMIN, json=ISSUE).json()["token"]
    with store.engine.begin() as db:
        db.exec_driver_sql(
            "CREATE TRIGGER fail_delete BEFORE DELETE ON api_tokens BEGIN SELECT RAISE(ABORT, 'rollback'); END"
        )
    assert api.post(ALL, headers=ADMIN, json=CONFIRM).status_code == 500
    for value in (session, pat):
        assert api.get("/me", headers=bearer(value)).status_code == 200


def test_enterprise_issuance_remains_available_without_self_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS", "1")
    monkeypatch.setenv("FRAMEOUT_TOKEN_OPERATOR", KEY)
    monkeypatch.setenv("FRAMEOUT_PAT_MAX_DAYS", "7")
    app = create_app("sqlite://", "internal", oidc=OIDC)
    api = TestClient(app)
    _, session, _ = app.state.store.sign_in_identity(
        ISSUER, ISSUE["subject"], "a@example.test", True
    )
    me = bearer(session)
    assert api.post("/me/tokens", headers=me, json={"name": "mine"}).status_code == 403
    assert api.post(PATH, headers=me, json=ISSUE).status_code == 403
    too_long = {**ISSUE, "expires_in_days": 8}
    assert api.post(PATH, headers=ADMIN, json=too_long).status_code == 422
    issued = api.post(PATH, headers=ADMIN, json=ISSUE)
    assert issued.status_code == 201 and issued.json()["expires_at"]
    pat = bearer(issued.json()["token"])
    assert api.get("/me", headers=pat).status_code == 200
    listing = api.get("/me/tokens", headers=me).json()
    assert listing["can_create"] is False and listing["max_days"] == 7
    assert listing["tokens"][0]["id"] == issued.json()["id"]
    assert api.delete(f"/me/tokens/{issued.json()['id']}", headers=me).status_code == 204
    assert api.get("/me", headers=pat).status_code == 401
