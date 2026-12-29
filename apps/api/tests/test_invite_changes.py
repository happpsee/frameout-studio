"""A stale tab cannot overwrite the latest invitation or cancel a different recipient."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_invite_mail import ACCEPT, account, config

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.teams import InviteLink


def test_preconditions_rechecked_on_commit(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    mailed: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: mailed.append(token))
    app = create_app("sqlite://", "internal")
    api = TestClient(app)
    owner = account(api, "owner@example.test")
    guest = account(api, "guest@example.test")
    tid = api.post("/teams", json={"name": "Studio"}, headers=owner).json()["id"]
    path = f"/teams/{tid}/invites"
    body = {"email": "guest@example.test", "expected": "new"}
    initial = api.post(path, headers=owner, json=body).json()["invites"][0]
    with app.state.store.session.begin() as db:
        link = db.scalar(select(InviteLink))
        assert link
        link.created_at = datetime.now(UTC) - timedelta(minutes=3)
    stale = api.post(path, headers=owner, json=body)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "INVITE_CHANGED"
    body["expected"] = initial["revision"]
    renewed = api.post(path, headers=owner, json=body).json()["invites"][0]
    assert renewed["revision"] != initial["revision"]
    assert api.post(path, headers=owner, json=body).status_code == 409
    old_path = f"{path}/{initial['id']}/{initial['revision']}"
    assert api.delete(old_path, headers=owner).status_code == 409
    assert len(mailed) == 2
    assert api.post(ACCEPT, headers=guest, json={"token": mailed[1]}).status_code == 200
    assert api.post(path, headers=owner, json={"email": "other@example.test"}).status_code == 200
    assert api.delete(old_path, headers=owner).status_code == 409
    pending = api.get(f"/teams/{tid}", headers=owner).json()["invites"]
    assert [i["email"] for i in pending] == ["other@example.test"]
    latest = f"{path}/{pending[0]['id']}/{pending[0]['revision']}"
    assert api.delete(latest, headers=guest).status_code == 403
    assert api.delete(latest, headers=owner).json()["invites"] == []


def test_reinviting_the_same_local_email_invalidates_a_stale_cancel() -> None:
    api = TestClient(create_app("sqlite://", "internal"))
    owner = account(api, "owner@example.test")
    tid = api.post("/teams", json={"name": "Studio"}, headers=owner).json()["id"]
    path = f"/teams/{tid}/invites"
    body = {"email": "guest@example.test", "expected": "new"}
    first = api.post(path, headers=owner, json=body).json()["invites"][0]
    cancel = f"{path}/{first['id']}/{first['revision']}"
    assert api.delete(cancel, headers=owner).status_code == 200
    replacement = api.post(path, headers=owner, json=body).json()["invites"][0]
    assert api.delete(cancel, headers=owner).status_code == 409
    assert replacement["revision"] != first["revision"]
    assert api.get(f"/teams/{tid}", headers=owner).json()["invites"] == [replacement]
