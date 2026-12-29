import hashlib
from pathlib import Path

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


def test_teams_invites_and_publishing() -> None:
    api, _store = client()

    def sign_up(email: str) -> dict[str, str]:
        made = api.post(
            "/accounts", json={"email": email, "password": "12345678"}, headers=INTERNAL
        )
        return {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}

    owner, ann = sign_up("owner@x.co"), sign_up("ann@x.co")
    team = api.post("/teams", json={"name": "雨夜组"}, headers=owner).json()
    assert (team["role"], team["can_publish"]) == ("owner", True)
    tid = team["id"]
    # A registered email joins at once; an unregistered one waits and joins when it signs up.
    api.post(f"/teams/{tid}/invites", json={"email": "Ann@x.co"}, headers=owner)
    pending = api.post(f"/teams/{tid}/invites", json={"email": "bo@x.co"}, headers=owner).json()
    assert [i["email"] for i in pending["invites"]] == ["bo@x.co"]
    item = pending["invites"][0]
    assert item["expires_at"] is None and item["resend_at"] is None and not item["expired"]
    assert api.get(f"/teams/{tid}", headers=ann).json()["invites"] == []
    bo = sign_up("bo@x.co")
    assert [t["name"] for t in api.get("/teams", headers=bo).json()["teams"]] == ["雨夜组"]
    shown = api.get(f"/teams/{tid}", headers=ann).json()
    assert shown["invites"] == [] and len(shown["members"]) == 3

    # Only the owner invites and grants publishing; a member can leave, the owner cannot.
    ann_id = next(m["user_id"] for m in shown["members"] if m["email"] == "ann@x.co")
    refused = api.post(f"/teams/{tid}/invites", json={"email": "c@x.co"}, headers=ann)
    assert refused.status_code == 403
    granted = api.patch(f"/teams/{tid}/members/{ann_id}", json={"can_publish": True}, headers=owner)
    assert next(m for m in granted.json()["members"] if m["user_id"] == ann_id)["can_publish"]
    owner_id = team["members"][0]["user_id"]
    assert api.delete(f"/teams/{tid}/members/{owner_id}", headers=owner).status_code == 409
    assert api.delete(f"/teams/{tid}/members/{ann_id}", headers=ann).status_code == 204
    # Out of the team, it is not there to see.
    assert api.get(f"/teams/{tid}", headers=ann).status_code == 404


def test_team_library_versions_and_media(tmp_path: Path) -> None:
    app = create_app("sqlite://", "internal", tmp_path)
    api = TestClient(app)

    def sign_up(email: str) -> dict[str, str]:
        made = api.post(
            "/accounts", json={"email": email, "password": "12345678"}, headers=INTERNAL
        )
        return {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}

    owner, ann = sign_up("owner@x.co"), sign_up("ann@x.co")
    tid = api.post("/teams", json={"name": "雨夜组"}, headers=owner).json()["id"]
    api.post(f"/teams/{tid}/invites", json={"email": "ann@x.co"}, headers=owner)
    picture = b"\x89PNG fixture"
    digest = hashlib.sha256(picture).hexdigest()
    look = {
        "id": "l1",
        "name": "默认",
        "description": "",
        "images": [{"hash": digest, "view": "正面"}],
    }
    content = {
        "kind": "character",
        "name": "阿青",
        "aliases": [],
        "description": "短发",
        "looks": [look],
    }

    # A version's pictures must be uploaded first; a member without publishing cannot do either.
    missing = api.post(f"/teams/{tid}/assets", json={"content": content}, headers=owner)
    assert (missing.status_code, missing.json()["error"]["message"]) == (409, digest)
    png = {"content-type": "image/png"}
    assert (
        api.put(f"/teams/{tid}/media/{digest}", content=picture, headers={**ann, **png}).status_code
        == 403
    )
    wrong = api.put(f"/teams/{tid}/media/{'0' * 64}", content=picture, headers={**owner, **png})
    assert wrong.status_code == 400
    assert (
        api.put(
            f"/teams/{tid}/media/{digest}", content=picture, headers={**owner, **png}
        ).status_code
        == 204
    )

    first = api.post(f"/teams/{tid}/assets", json={"content": content}, headers=owner).json()
    assert (first["number"], first["published_by"]) == (1, "owner@x.co")
    changed = {**content, "description": "长发"}
    again = {"asset_id": first["asset_id"], "content": changed}
    assert api.post(f"/teams/{tid}/assets", json=again, headers=owner).json()["number"] == 2
    assert api.post(f"/teams/{tid}/assets", json=again, headers=ann).status_code == 403

    # Members see the newest version, every older one unchanged, and the pictures.
    latest = api.get(f"/teams/{tid}/assets", headers=ann).json()["assets"]
    assert [(a["number"], a["content"]["description"]) for a in latest] == [(2, "长发")]
    history = api.get(f"/teams/{tid}/assets/{first['asset_id']}/versions", headers=ann).json()
    assert [v["content"]["description"] for v in history["versions"]] == ["长发", "短发"]
    got = api.get(f"/teams/{tid}/media/{digest}", headers=ann)
    assert (got.content, got.headers["content-type"]) == (picture, "image/png")
    outsider = sign_up("out@x.co")
    assert api.get(f"/teams/{tid}/media/{digest}", headers=outsider).status_code == 404


def test_a_video_is_charged_when_it_is_made_and_given_back_when_it_fails() -> None:
    api, store = client()
    made = api.post("/accounts", json={"email": "v@b.co", "password": "12345678"}, headers=INTERNAL)
    me = {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}
    store.top_up("v@b.co", 1000, "test")

    def submit(task: str) -> int:
        hold = api.post("/holds", json={"amount_fen": 300, "detail": "video"}, headers=me).json()
        api.post(f"/holds/{hold['hold_id']}/task", json={"task": task}, headers=INTERNAL)
        return int(hold["hold_id"])

    submit("ark:a")
    submit("ark:b")
    assert api.get("/me", headers=me).json()["balance_fen"] == 400
    finish = "/tasks/finish?task={}"
    assert api.post(finish.format("ark:a"), json={"ok": True}, headers=INTERNAL).json()["closed"]
    assert api.post(finish.format("ark:b"), json={"ok": False}, headers=INTERNAL).json()["closed"]
    # Asking again changes nothing.
    assert not api.post(finish.format("ark:a"), json={"ok": True}, headers=INTERNAL).json()[
        "closed"
    ]
    assert api.get("/me", headers=me).json()["balance_fen"] == 700
    # A hold left open shows up as stale after a while.
    submit("ark:c")
    assert api.get("/holds/stale?minutes=0", headers=INTERNAL).json()[0]["task"] == "ark:c"


def test_a_hold_is_closed_once_and_a_task_is_only_its_owners() -> None:
    api, store = client()
    users = []
    for email in ("a@v.co", "b@v.co"):
        made = api.post(
            "/accounts", json={"email": email, "password": "12345678"}, headers=INTERNAL
        )
        users.append({**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"})
        store.top_up(email, 1000, "test")
    hold = api.post("/holds", json={"amount_fen": 300}, headers=users[0]).json()["hold_id"]
    api.post(f"/holds/{hold}/task", json={"task": "ark:x"}, headers=INTERNAL)

    # Settling twice charges once; giving back after settling changes nothing.
    assert api.post(f"/holds/{hold}/settle", json={}, headers=INTERNAL).status_code == 200
    assert api.post(f"/holds/{hold}/settle", json={}, headers=INTERNAL).status_code == 409
    api.post(f"/holds/{hold}/void", headers=INTERNAL)
    assert api.get("/me", headers=users[0]).json()["balance_fen"] == 700

    assert api.get("/me/tasks?task=ark:x", headers=users[0]).status_code == 204
    assert api.get("/me/tasks?task=ark:x", headers=users[1]).status_code == 404

    # Stale holds come page by page, so a long-running task never hides the ones after it.
    for _ in range(3):
        api.post("/holds", json={"amount_fen": 1}, headers=users[1])
    first = [h["hold_id"] for h in api.get("/holds/stale?minutes=0", headers=INTERNAL).json()]
    after = api.get(f"/holds/stale?minutes=0&after={first[0]}", headers=INTERNAL).json()
    assert [h["hold_id"] for h in after] == first[1:]
