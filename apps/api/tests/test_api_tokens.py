"""个人 API 令牌：代表这个人调用；不能再造令牌；删掉就失效。"""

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
