from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from frameout_api.main import create_app

INTERNAL = {"X-Internal-Token": "internal"}
MP4 = b"\0\0\0\x20ftypisom\0\0\0\0video"


def register(api: TestClient, who: str) -> dict[str, str]:
    made = api.post(
        "/accounts", headers=INTERNAL, json={"email": f"{who}@example.org", "password": "12345678"}
    )
    return {**INTERNAL, "Authorization": "Bearer " + made.json()["token"]}


def test_assign_deliver_and_review_privately(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("FRAMEOUT_S3_BUCKET", raising=False)
    api = TestClient(create_app("sqlite://", "internal", media_dir=tmp_path))
    owner, editor, artist, stranger = [
        register(api, who) for who in ["owner", "editor", "artist", "stranger"]
    ]
    team = api.post("/teams", headers=owner, json={"name": "雾港"}).json()
    root = "/teams/" + team["id"]
    for who in ["editor", "artist"]:
        team = api.post(
            root + "/invites", headers=owner, json={"email": f"{who}@example.org"}
        ).json()
    people = {m["email"].split("@")[0]: m["user_id"] for m in team["members"]}
    ep = {"title": "第一集", "editor_id": people["editor"]}
    listing = root + "/episodes"
    assert api.get(listing, headers=stranger).status_code == 404
    assert api.post(listing, headers=artist, json=ep).status_code == 403
    episode = api.post(listing, headers=owner, json=ep).json()
    path = listing + "/" + episode["id"]
    assert api.get(path, headers=editor).json()["can_direct"]
    assert not api.get(path, headers=artist).json()["can_direct"]
    data = {"first": 12, "last": 20, "assignee_id": people["artist"]}
    assert api.post(path + "/assign", headers=artist, json=data).status_code == 403
    assert api.post(path + "/assign", headers=owner, json={**data, "last": 250}).status_code == 422
    shots = api.post(path + "/assign", headers=editor, json=data).json()["shots"]
    assert [s["number"] for s in shots] == list(range(12, 21))
    change = {"first": 11, "last": 12, "assignee_id": people["editor"]}
    assert api.post(path + "/assign", headers=owner, json=change).status_code == 409
    assert len(api.get(path, headers=owner).json()["shots"]) == 9

    def deliver(as_user: dict[str, str], revision: int, video: bytes = MP4) -> Response:
        return api.post(
            path + "/deliver",
            headers=as_user,
            data={"number": 12, "revision": revision, "duration_ms": 4500},
            files={"video": ("private-filename.mp4", video, "video/mp4")},
        )

    assert deliver(editor, 1).status_code == 403
    assert deliver(stranger, 1).status_code == 404
    assert deliver(artist, 1, b"not a video").status_code == 422
    result = deliver(artist, 1)
    assert result.status_code == 201 and "private-filename" not in result.text
    assert deliver(artist, 1).status_code == 409
    old = result.json()["shots"][0]
    assert old["status"] == "submitted"
    clip = root + "/clips/" + old["takes"][0]["id"]
    assert api.get(clip + "/video", headers=editor).content == MP4
    assert api.get(clip + "/video", headers=stranger).status_code == 404
    other = "/teams/" + api.post("/teams", headers=owner, json={"name": "另一个团队"}).json()["id"]
    assert (
        api.get(other + "/clips/" + old["takes"][0]["id"] + "/video", headers=owner).status_code
        == 404
    )
    assert api.get(other + "/episodes/" + episode["id"], headers=owner).status_code == 404
    note = {
        "take_id": old["takes"][0]["id"],
        "revision": old["revision"],
        "at_ms": 1250,
        "message": "回头早了",
        "mention_id": people["artist"],
        "decision": "redo",
    }
    assert api.post(path + "/review", headers=artist, json=note).status_code == 403
    assert (
        api.post(path + "/review", headers=owner, json={**note, "at_ms": 5100}).status_code == 422
    )
    assert (
        api.post(path + "/review", headers=owner, json={**note, "mention_id": 998}).status_code
        == 404
    )
    back = api.post(path + "/review", headers=editor, json=note).json()["shots"][0]
    assert back["status"] == "redo"
    saved = back["takes"][0]["notes"][0]
    assert (saved["author_id"], saved["at_ms"], saved["mention_id"]) == (
        people["editor"],
        1250,
        people["artist"],
    )
    new = deliver(artist, back["revision"]).json()["shots"][0]
    assert [take["version"] for take in new["takes"]] == [2, 1]
    assert new["takes"][0]["notes"] == [] and new["takes"][1]["notes"] == [saved]
    assert api.post(path + "/review", headers=editor, json=note).status_code == 409
    approval = {
        **note,
        "take_id": new["takes"][0]["id"],
        "revision": new["revision"],
        "decision": "approved",
        "message": "",
    }
    final = api.post(path + "/review", headers=owner, json=approval).json()["shots"][0]
    assert final["status"] == "approved"
    assert deliver(artist, final["revision"]).status_code == 409
    assert api.patch(path, headers=owner, json={"title": "第一集"}).json()["editor_id"] is None
    assert api.post(path + "/review", headers=editor, json=approval).status_code == 403
    api.delete(root + "/members/" + str(people["artist"]), headers=owner)
    assert api.get(clip + "/video", headers=artist).status_code == 404
    assert api.get(path, headers=artist).status_code == 404


def test_s3_delivery_rechecks_assignment_and_discards_conflicts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from collections.abc import Iterator
    from typing import BinaryIO

    from frameout_api import episode_routes
    from frameout_api.team_episodes import Shot

    files: dict[str, bytes] = {}
    interfere = False

    class Videos:
        def __init__(self, prefix: str) -> None:
            self.enabled = prefix == "teams/"

        def put(self, key: str, stream: BinaryIO, kind: str) -> None:
            assert kind == "video/mp4"
            files[key] = stream.read()
            if interfere:
                # A second client claimed the slot while these bytes were being stored.
                with app.state.store.session.begin() as db:
                    db.get(Shot, (episode, 1)).status = "submitted"

        def open(self, key: str) -> Iterator[bytes]:
            yield files[key]

        def delete(self, key: str) -> None:
            del files[key]

    monkeypatch.setattr(episode_routes, "VideoStore", Videos)
    app = create_app("sqlite://", "internal", tmp_path)
    api = TestClient(app)
    owner = register(api, "owner")
    team = api.post("/teams", headers=owner, json={"name": "演示"}).json()
    base = "/teams/" + team["id"]
    episode = api.post(base + "/episodes", headers=owner, json={"title": "试播"}).json()["id"]
    path = base + "/episodes/" + episode
    data = {"first": 1, "last": 2, "assignee_id": team["members"][0]["user_id"]}
    assert api.post(path + "/assign", headers=owner, json=data).status_code == 200

    def send(number: int) -> Response:
        return api.post(
            path + "/deliver",
            headers=owner,
            data={"number": number, "revision": 1, "duration_ms": 3000},
            files={"video": ("test.mp4", MP4, "video/mp4")},
        )

    interfere = True
    assert send(1).status_code == 409 and not files
    interfere = False
    done = send(2)
    assert done.status_code == 201
    take = done.json()["shots"][1]["takes"][0]
    assert files == {team["id"] + "/" + take["id"]: MP4}
    assert api.get(base + "/clips/" + take["id"] + "/video", headers=owner).content == MP4
    assert not (tmp_path / "episodes").exists()
