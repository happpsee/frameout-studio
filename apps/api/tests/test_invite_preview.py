"""Recipient-only invitation previews are read-only and never substitute for confirmation."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_invite_mail import ACCEPT, INTERNAL, account, config

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.teams import InviteLink

PREVIEW = "/teams/invitations/preview"


def test_preview_only_for_recipient_and_recheck_on_accept(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    app = create_app("sqlite://", "internal")
    api = TestClient(app)
    owner = account(api, "owner@example.test")
    me = account(api, "guest@example.test")
    pat = api.post("/me/tokens", headers=me, json={"name": "ci"}).json()["token"]
    tid = api.post("/teams", headers=owner, json={"name": "剪辑组"}).json()["id"]
    path = f"/teams/{tid}/invites"
    guest = {"email": "guest@example.test"}
    invite = api.post(path, headers=owner, json=guest).json()["invites"][0]
    body = {"token": sent[-1]}
    for headers, status, code in (
        (INTERNAL, 401, "SIGNED_OUT"),
        ({**INTERNAL, "Authorization": "Bearer " + pat}, 403, "NEEDS_SIGN_IN"),
        (owner, 403, "INVITE_EMAIL"),
    ):
        response = api.post(PREVIEW, headers=headers, json=body)
        assert response.status_code == status
        assert response.json()["error"]["code"] == code
        assert all(
            value not in response.text for value in ("剪辑组", guest["email"], body["token"])
        )
    for _ in range(2):
        current = api.post(PREVIEW, headers=me, json=body)
        assert current.status_code == 200
        assert current.json() == {"name": "剪辑组", "expires_at": invite["expires_at"]}
        assert api.get("/teams", headers=me).json()["teams"] == []
    assert api.delete(f"{path}/{invite['id']}", headers=owner).status_code == 200
    for action in (PREVIEW, ACCEPT):
        response = api.post(action, headers=me, json=body)
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "INVALID_INVITE"
    api.post(path, headers=owner, json=guest)
    with app.state.store.session.begin() as db:
        link = db.scalar(select(InviteLink))
        assert link
        link.created_at = datetime.now(UTC) - timedelta(days=8)
    assert api.post(PREVIEW, headers=me, json={"token": sent[-1]}).status_code == 404
    api.post(path, headers=owner, json=guest)
    body = {"token": sent[-1]}
    assert api.post(PREVIEW, headers=me, json=body).status_code == 200
    assert api.post(ACCEPT, headers=me, json=body).status_code == 200
    assert api.post(PREVIEW, headers=me, json=body).status_code == 404
