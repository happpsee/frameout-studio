"""个人 API 令牌：代表这个人调用；不能再造令牌；删掉就失效。"""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from frameout_api.main import create_app

INTERNAL = {"X-Internal-Token": "internal"}


def test_a_personal_token_acts_as_its_person_until_removed() -> None:
    api = TestClient(create_app("sqlite://", "internal"))
    made = api.post("/accounts", json={"email": "a@b.co", "password": "12345678"}, headers=INTERNAL)
    me = {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}

    created = api.post("/me/tokens", json={"name": "流水线"}, headers=me)
    assert created.status_code == 201
    token = created.json()["token"]
    assert token.startswith("fo_pat_")
    pat = {**INTERNAL, "Authorization": f"Bearer {token}"}
    assert api.get("/me", headers=pat).json()["email"] == "a@b.co"
    # Listed without the secret; a token cannot make or list tokens.
    listed = api.get("/me/tokens", headers=me).json()["tokens"]
    assert [t["name"] for t in listed] == ["流水线"] and "token" not in listed[0]
    assert listed[0]["used_at"] is not None
    assert api.post("/me/tokens", json={"name": "x"}, headers=pat).status_code == 403

    assert api.delete(f"/me/tokens/{listed[0]['id']}", headers=me).status_code == 204
    assert api.get("/me", headers=pat).status_code == 401


def test_disabling_self_service_keeps_existing_tokens_and_owner_controls(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db = "sqlite:///" + str(tmp_path / "account.db")
    flag = "FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS"
    path = "/me/tokens"
    monkeypatch.delenv(flag, raising=False)
    original = create_app(db, "internal")
    _, session = original.state.store.register("owner@example.test", "test-only")
    me = {**INTERNAL, "Authorization": f"Bearer {session}"}
    before = TestClient(original)
    made = before.post(path, json={"name": "existing"}, headers=me).json()
    pat = {**INTERNAL, "Authorization": f"Bearer {made['token']}"}
    original.state.store.engine.dispose()

    monkeypatch.setenv(flag, "1")
    api = TestClient(create_app(db, "internal"))
    denied = api.post(path, json={"name": "new", "expires_in_days": 1}, headers=me)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "SELF_SERVICE_TOKENS_DISABLED"
    assert api.get("/me", headers=pat).status_code == 200
    listing = api.get(path, headers=me).json()
    assert listing["can_create"] is False
    assert [row["id"] for row in listing["tokens"]] == [made["id"]]
    assert "token" not in listing["tokens"][0]
    assert api.post(path, json={"name": "new"}, headers=INTERNAL).status_code == 401
    assert (
        api.post(path, json={"name": "new"}, headers=pat).json()["error"]["code"] == "NEEDS_SIGN_IN"
    )
    assert api.delete(f"{path}/{made['id']}", headers=me).status_code == 204
    assert api.get("/me", headers=pat).status_code == 401

    for value in ["0", ""]:
        monkeypatch.setenv(flag, value)
        enabled = TestClient(create_app(db, "internal"))
        assert enabled.get(path, headers=me).json()["can_create"] is True
        assert enabled.post(path, json={"name": "new"}, headers=me).status_code == 201


@pytest.mark.parametrize("value", ["true", "01", " 1 ", "private-value"])
def test_invalid_self_service_policy_fails_without_echoing_the_value(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    key = "FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS"
    monkeypatch.setenv(key, value)
    with pytest.raises(ValueError, match=key) as error:
        create_app("sqlite://", "internal")
    assert value not in str(error.value)
