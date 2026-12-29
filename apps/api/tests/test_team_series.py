from pathlib import Path

from fastapi.testclient import TestClient

from frameout_api.main import create_app

INTERNAL = {"X-Internal-Token": "internal"}


def test_per_series_permissions_and_inbox(tmp_path: Path) -> None:
    api = TestClient(create_app("sqlite://", "internal", media_dir=tmp_path))

    def user(name: str) -> dict[str, str]:
        token = api.post(
            "/accounts",
            headers=INTERNAL,
            json={"email": name + "@example.org", "password": "pass-test"},
        ).json()["token"]
        return {**INTERNAL, "Authorization": "Bearer " + token}

    owner, alice, bob, cam = [user(name) for name in ("owner", "alice", "bob", "cam")]
    team = api.post("/teams", headers=owner, json={"name": "海岸组"}).json()
    root = "/teams/" + team["id"]
    for name in ("alice", "bob", "cam"):
        team = api.post(
            root + "/invites", headers=owner, json={"email": name + "@example.org"}
        ).json()
    people = {m["email"].split("@")[0]: m["user_id"] for m in team["members"]}
    series = root + "/series"
    cuts = root + "/episodes"
    notices = root + "/notices"
    grants = [
        {"user_id": people["alice"], "edit": True},
        {"user_id": people["bob"], "deliver": True},
        {"user_id": people["cam"]},
    ]
    data = {"title": "海岸", "grants": grants}
    assert api.post(series, headers=alice, json=data).status_code == 403
    assert (
        api.post(series, headers=owner, json={**data, "grants": [{"user_id": 500}]}).status_code
        == 422
    )
    show = api.post(series, headers=owner, json=data).json()[0]
    other = api.post(series, headers=owner, json={"title": "另一部剧"}).json()
    hidden = next(s["id"] for s in other if s["id"] != show["id"])
    assert len(api.get(series, headers=bob).json()) == 1
    ep = api.post(cuts, headers=owner, json={"series_id": show["id"], "title": "开篇"}).json()
    another = api.post(cuts, headers=owner, json={"series_id": hidden, "title": "私密"}).json()
    path = cuts + "/" + ep["id"]
    assert api.get(cuts + "/" + another["id"], headers=alice).status_code == 404
    assert [item["title"] for item in api.get(cuts, headers=cam).json()] == ["开篇"]
    assert not api.get(path, headers=cam).json()["can_comment"]
    assert api.get(path, headers=alice).json()["can_direct"]
    assert not api.get(path, headers=bob).json()["can_direct"]
    assign = {"first": 1, "last": 1, "assignee_id": people["bob"]}
    for who in (cam, bob):
        assert api.post(path + "/assign", headers=who, json=assign).status_code == 403
    assert (
        api.post(
            path + "/assign", headers=owner, json={**assign, "assignee_id": people["alice"]}
        ).status_code
        == 403
    )
    assert api.post(path + "/assign", headers=alice, json=assign).status_code == 200
    episode = api.post(
        path + "/deliver",
        headers=bob,
        data={"number": 1, "revision": 1, "duration_ms": 4500},
        files={"video": ("clip.mp4", b"\0\0\0\x20ftypisom\0\0\0\0video", "video/mp4")},
    ).json()
    shot = episode["shots"][0]
    take = shot["takes"][0]["id"]
    video = root + "/clips/" + take + "/video"
    assert api.get(video, headers=cam).status_code == 200
    assert api.get(notices, headers=bob).json()["unread"] == 0
    for who in (alice, owner):
        assert api.get(notices, headers=who).json()["items"][0]["kind"] == "delivered"
    review = {
        "take_id": take,
        "revision": shot["revision"],
        "at_ms": 1100,
        "message": "修改",
        "mention_id": people["cam"],
    }
    assert api.post(path + "/review", headers=cam, json=review).status_code == 403
    assert (
        api.post(path + "/review", headers=alice, json={**review, "decision": "redo"}).status_code
        == 200
    )
    note = api.get(notices, headers=cam).json()["items"][0]
    assert (note["kind"], note["number"], note["at_ms"], note["version"]) == ("mention", 1, 1100, 1)
    assert api.patch(notices + "/" + str(note["id"]), headers=bob, json={}).status_code == 404
    assert api.patch(notices + "/" + str(note["id"]), headers=cam, json={}).json()["unread"] == 0
    assert api.get(notices, headers=bob).json()["items"][0]["kind"] == "redo"
    asset = {
        "name": "林舟",
        "kind": "character",
        "description": "外套",
        "aliases": [],
        "looks": [{"id": "l", "name": "默认", "description": "", "images": []}],
    }
    aid = api.post(root + "/assets", headers=owner, json={"content": asset}).json()["asset_id"]
    api.post(
        root + "/assets",
        headers=owner,
        json={"asset_id": aid, "content": {**asset, "description": "长衫"}},
    )
    inbox = api.get(notices, headers=bob).json()
    assert inbox["unread"] == 2
    assert inbox["items"][0]["kind"] == "asset" and inbox["items"][0]["label"] == "林舟"
    assert api.patch(notices + "/read", headers=bob, json={}).json()["unread"] == 0
    changed = {
        **data,
        "revision": show["revision"],
        "grants": [grants[0], {"user_id": people["bob"]}],
    }
    edit = series + "/" + show["id"]
    assert api.patch(edit, headers=owner, json=changed).status_code == 200
    assert api.patch(edit, headers=owner, json=changed).status_code == 409
    for resource in (path, video):
        assert api.get(resource, headers=cam).status_code == 404
    assert [n["kind"] for n in api.get(notices, headers=cam).json()["items"]] == ["asset"]
    assert (
        api.post(
            path + "/deliver",
            headers=bob,
            data={"number": 1, "revision": 3, "duration_ms": 2000},
            files={"video": ("private.mp4", b"video", "video/mp4")},
        ).status_code
        == 403
    )
    stale = {**changed, "revision": show["revision"] + 1}
    api.delete(root + "/members/" + str(people["alice"]), headers=owner)
    assert api.get(notices, headers=alice).status_code == 404
    api.post(root + "/invites", headers=owner, json={"email": "alice@example.org"})
    assert api.get(notices, headers=alice).json()["unread"] == 0
    assert api.get(path, headers=alice).status_code == 404
    assert api.patch(edit, headers=owner, json=stale).status_code == 409
