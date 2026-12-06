from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool

from frameout_api.main import create_app
from frameout_api.store import Store

INTERNAL = {"X-Internal-Token": "internal"}


def client() -> tuple[TestClient, Store]:
    app = create_app("sqlite://", "internal")
    store: Store = app.state.store
    return TestClient(app), store


def test_accounts_balance_and_holds_never_overdraw() -> None:
    api, store = client()
    # Only the BFF may call the backend.
    assert (
        api.post("/accounts", json={"email": "a@b.co", "password": "12345678"}).status_code == 403
    )

    made = api.post("/accounts", json={"email": "A@b.co", "password": "12345678"}, headers=INTERNAL)
    assert made.status_code == 201
    token = made.json()["token"]
    me = {**INTERNAL, "Authorization": f"Bearer {token}"}
    assert api.get("/me", headers=me).json() == {"id": 1, "email": "a@b.co", "balance_fen": 0}
    assert (
        api.post("/accounts", json={"email": "a@b.co", "password": "12345678"}, headers=INTERNAL)
    ).status_code == 409
    bad = api.post(
        "/sessions", json={"email": "a@b.co", "password": "wrong-pass"}, headers=INTERNAL
    )
    assert bad.status_code == 401

    # Nothing to spend yet; a top-up, then a hold that is settled for less than was held.
    assert api.post("/holds", json={"amount_fen": 60}, headers=me).status_code == 402
    store.top_up("a@b.co", 100, "test")
    held = api.post("/holds", json={"amount_fen": 60, "detail": "image"}, headers=me).json()
    assert held["balance_fen"] == 40
    # A second call cannot spend money the first one holds.
    assert api.post("/holds", json={"amount_fen": 60}, headers=me).status_code == 402
    settled = api.post(
        f"/holds/{held['hold_id']}/settle", json={"amount_fen": 30}, headers=INTERNAL
    )
    assert settled.json() == {"balance_fen": 70}
    # A failed call gives its hold back.
    again = api.post("/holds", json={"amount_fen": 50}, headers=me).json()
    assert api.post(f"/holds/{again['hold_id']}/void", headers=INTERNAL).status_code == 204
    assert api.get("/me", headers=me).json()["balance_fen"] == 70
    kinds = [(e["kind"], e["amount_fen"]) for e in api.get("/me/entries", headers=me).json()]
    assert kinds == [("charge", -30), ("topup", 100)]

    assert api.delete("/sessions", headers=me).status_code == 204
    assert api.get("/me", headers=me).status_code == 401


def test_sqlite_memory_pool_is_shared() -> None:
    # The in-memory database must be one database for the whole app, not one per connection.
    assert isinstance(client()[1].engine.pool, StaticPool)
