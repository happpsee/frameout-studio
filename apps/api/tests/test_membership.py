"""Actions prepared before a departure must not target the next membership of that user."""

from pathlib import Path
from sqlite3 import connect
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from frameout_api.main import create_app

INTERNAL = {"X-Internal-Token": "internal"}
MEMBER = {"email": "artist@example.test"}


def register(api: TestClient, email: str) -> dict[str, str]:
    token = api.post(
        "/accounts", headers=INTERNAL, json={"email": email, "password": "fixture-only"}
    ).json()["token"]
    return {**INTERNAL, "Authorization": "Bearer " + token}


def row(detail: dict[str, Any]) -> dict[str, Any]:
    return next(m for m in detail["members"] if m["email"] == MEMBER["email"])


@pytest.mark.parametrize(
    "action", ["publish", "allow", "remove", "leave", "new-series", "existing-series"]
)
def test_old_member_form_cannot_target_a_rejoined_user(tmp_path: Path, action: str) -> None:
    with TestClient(create_app("sqlite://", "internal", media_dir=tmp_path)) as api:
        owner = register(api, "owner@example.test")
        artist = register(api, MEMBER["email"])
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "剧组"}).json()["id"]
        first = row(api.post(path + "/invites", headers=owner, json=MEMBER).json())
        person = "/members/" + str(first["user_id"])
        original = first["membership_id"]
        series = path + "/series"
        show = api.post(series, headers=owner, json={"title": "海岸"}).json()[0]
        # Simulate an older, unversioned client removing and inviting the same account.
        assert api.delete(path + person, headers=owner).status_code == 204
        current = row(api.post(path + "/invites", headers=owner, json=MEMBER).json())
        assert first["user_id"] == current["user_id"]

        def submit(version: str) -> Response:
            body = {"membership_id": version}
            if action == "publish":
                return api.patch(path + person, headers=owner, json={**body, "can_publish": True})
            if action == "allow":
                return api.patch(
                    path + "/wallet" + person, headers=owner, json={**body, "limit_fen": 5000}
                )
            if action in {"remove", "leave"}:
                return api.delete(
                    path + person + "/" + version, headers=owner if action == "remove" else artist
                )
            grants = [{**body, "user_id": first["user_id"], "edit": True, "deliver": True}]
            if action == "new-series":
                return api.post(series, headers=owner, json={"title": "新剧", "grants": grants})
            return api.patch(
                series + "/" + show["id"],
                headers=owner,
                json={**show, "title": "变更", "grants": grants},
            )

        rejected = submit(original)
        assert (
            rejected.status_code == 409 and rejected.json()["error"]["code"] == "MEMBERSHIP_CHANGED"
        )
        assert original != current["membership_id"]
        assert row(api.get(path, headers=owner).json())["can_publish"] is False
        wallet = row(api.get(path + "/wallet", headers=owner).json())
        assert wallet["limit_fen"] == 0 and wallet["membership_id"] == current["membership_id"]
        assert api.get(series, headers=owner).json() == [show]
        assert api.get(series, headers=artist).json() == []
        assert submit(current["membership_id"]).is_success
        if action in {"remove", "leave"}:
            assert api.get(path, headers=artist).status_code == 404
        elif action == "publish":
            assert row(api.get(path, headers=owner).json())["can_publish"]
        elif action == "allow":
            assert row(api.get(path + "/wallet", headers=owner).json())["limit_fen"] == 5000
        else:
            assert api.get(series, headers=artist).json()[0]["edit"] is True


def test_existing_member_keeps_permission_and_stable_version_across_upgrade(tmp_path: Path) -> None:
    db = tmp_path / "upgrade.db"
    url = "sqlite:///" + str(db)
    with TestClient(create_app(url, "internal", media_dir=tmp_path)) as api:
        owner = register(api, "owner@example.test")
        register(api, MEMBER["email"])
        path = "/teams/" + api.post("/teams", headers=owner, json={"name": "剧组"}).json()["id"]
        initial = row(api.post(path + "/invites", headers=owner, json=MEMBER).json())
        person = "/members/" + str(initial["user_id"])
        assert api.patch(path + person, headers=owner, json={"can_publish": True}).is_success
        assert api.patch(
            path + "/wallet" + person, headers=owner, json={"limit_fen": 321}
        ).is_success
    with connect(db) as connection:
        if "nonce" in [r[1] for r in connection.execute("pragma table_info(team_members)")]:
            connection.execute("ALTER TABLE team_members DROP COLUMN nonce")
    with TestClient(create_app(url, "internal", media_dir=tmp_path)) as api:
        old = row(api.get(path, headers=owner).json())
        version = old["membership_id"]
        assert len(version) == 32 and old["can_publish"]
    with TestClient(create_app(url, "internal", media_dir=tmp_path)) as api:
        assert row(api.get(path, headers=owner).json()) == old
        wallet = row(api.get(path + "/wallet", headers=owner).json())
        assert wallet["limit_fen"] == 321 and wallet["membership_id"] == version
        assert api.delete(path + person + "/" + version, headers=owner).status_code == 204
        current = row(api.post(path + "/invites", headers=owner, json=MEMBER).json())
        assert current["membership_id"] != version and not current["can_publish"]
        assert api.delete(path + person + "/" + version, headers=owner).status_code == 409
        assert row(api.get(path + "/wallet", headers=owner).json())["limit_fen"] == 0
