import re
import socketserver
from datetime import UTC, datetime, timedelta
from email import message_from_bytes, policy
from threading import Thread

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.teams import InviteLink

INTERNAL = {"X-Internal-Token": "internal"}
ACCEPT = "/teams/invitations/accept"


def account(api: TestClient, email: str) -> dict[str, str]:
    made = api.post("/accounts", headers=INTERNAL, json={"email": email, "password": "test-pass"})
    return {**INTERNAL, "Authorization": "Bearer " + made.json()["token"]}


def config(monkeypatch: pytest.MonkeyPatch) -> None:
    for key, value in {
        "HOST": "127.0.0.1",
        "FROM": "invite@example.test",
        "USER": "",
        "PASSWORD": "",
        "TLS": "local",
    }.items():
        monkeypatch.setenv("FRAMEOUT_SMTP_" + key, value)
    monkeypatch.setenv("FRAMEOUT_PUBLIC_URL", "https://studio.example.test")


def test_invite_through_loopback_smtp_and_registration(monkeypatch: pytest.MonkeyPatch) -> None:
    messages: list[bytes] = []

    class Mailbox(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            self.wfile.write(b"220 local\r\n")
            while line := self.rfile.readline():
                if line.lower().startswith(b"quit"):
                    self.wfile.write(b"221 bye\r\n")
                    return
                if line.lower().startswith(b"data"):
                    self.wfile.write(b"354 send\r\n")
                    messages.append(b"".join(iter(self.rfile.readline, b".\r\n")))
                self.wfile.write(b"250 ok\r\n")

    config(monkeypatch)
    with socketserver.TCPServer(("127.0.0.1", 0), Mailbox) as server:
        server.timeout = 30
        monkeypatch.setenv("FRAMEOUT_SMTP_PORT", str(server.server_address[1]))
        thread = Thread(target=server.handle_request, daemon=True)
        thread.start()
        api = TestClient(create_app("sqlite://", "internal"))
        owner = account(api, "owner@example.test")
        tid = api.post("/teams", json={"name": "雨夜组"}, headers=owner).json()["id"]
        invite = api.post(
            f"/teams/{tid}/invites", json={"email": "New@example.test"}, headers=owner
        )
        assert invite.status_code == 200
        thread.join(10)
    letter = message_from_bytes(messages[0], policy=policy.default)
    assert letter["To"] == "new@example.test"
    text = letter.get_content()
    assert "雨夜组" in text
    token = re.findall(r"https://studio.example.test/#/join/([\w-]{43})", text)[0]
    assert token not in invite.text
    assert api.post(ACCEPT, json={"token": token}, headers=owner).status_code == 403
    new = account(api, "new@example.test")
    assert api.get("/teams", headers=new).json()["teams"] == []
    assert api.get(f"/teams/{tid}/wallet", headers=new).status_code == 404
    assert api.post(ACCEPT, json={"token": token}, headers=new).json()["id"] == tid
    wallet = api.get(f"/teams/{tid}/wallet", headers=new).json()
    assert wallet["members"][0]["limit_fen"] == 0
    assert api.post(ACCEPT, json={"token": token}, headers=new).status_code == 404


def test_registered_user_resend_expiry_cancel_and_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    sent: list[str] = []

    def save(self: InviteMail, email: str, team: str, token: str) -> None:
        sent.append(token)

    monkeypatch.setattr(InviteMail, "send", save)
    app = create_app("sqlite://", "internal")
    api = TestClient(app)
    owner = account(api, "owner@example.test")
    invited = account(api, "ann@example.test")
    team = api.post("/teams", json={"name": "testing"}, headers=owner).json()
    path = "/teams/" + team["id"] + "/invites"
    body = {"email": "ann@example.test"}
    assert api.post(path, headers=invited, json=body).status_code == 404
    assert (
        api.post(path, headers=owner, json={"email": "one@example.test,extra"}).status_code == 400
    )
    first = api.post(path, headers=owner, json=body).json()
    assert len(first["members"]) == 1 and len(sent) == 1
    assert api.post(path, headers=owner, json=body).status_code == 429
    with app.state.store.session.begin() as db:
        row = db.scalar(select(InviteLink))
        assert row and row.digest != sent[0]
        row.created_at = datetime.now(UTC) - timedelta(days=8)
    assert api.post(ACCEPT, json={"token": sent[0]}, headers=invited).status_code == 404
    assert api.post(path, headers=owner, json=body).status_code == 200
    assert sent[1] != sent[0]
    assert api.post(ACCEPT, json={"token": sent[0]}, headers=invited).status_code == 404
    api.delete(path + "/" + str(first["invites"][0]["id"]), headers=owner)
    assert api.post(ACCEPT, json={"token": sent[1]}, headers=invited).status_code == 404
    assert api.post(path, headers=owner, json=body).status_code == 200
    assert api.post(ACCEPT, json={"token": sent[2]}, headers=invited).status_code == 200


def test_smtp_is_opt_in_and_no_cleartext_on_remote(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    monkeypatch.setenv("FRAMEOUT_SMTP_HOST", "mail.example.test")
    with pytest.raises(ValueError):
        InviteMail.configured()
    monkeypatch.setenv("FRAMEOUT_SMTP_HOST", "")
    assert InviteMail.configured() is None
