import re
import socketserver
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email import message_from_bytes, policy
from pathlib import Path
from threading import Thread
from unittest.mock import Mock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from frameout_api.invite_mail import InviteMail
from frameout_api.main import create_app
from frameout_api.store import Store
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


def test_invite_wording_does_not_promise_password_registration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config(monkeypatch)
    mail = InviteMail.configured()
    assert mail
    with patch("frameout_api.invite_mail.smtplib.SMTP") as smtp:
        mail.send("member@example.test", "团队", "fixture")
        message = smtp.return_value.send_message.call_args.args[0]
    text = message.get_content()
    assert "还没有账号且注册入口未开放时，请联系管理员。" in text
    assert "登录或注册" not in text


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
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", "2")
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
    assert "雨夜组" in text and "2 天" in text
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


def test_smtp_address_at_startup(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    monkeypatch.setenv("FRAMEOUT_SMTP_TLS", "starttls")
    monkeypatch.setenv("FRAMEOUT_SMTP_HOST", "private-value:587")
    with pytest.raises(ValueError, match="FRAMEOUT_SMTP_HOST") as err:
        create_app("sqlite://", "internal")
    assert "FRAMEOUT_SMTP_PORT" in str(err.value)
    assert "private-value" not in str(err.value)


def test_smtp_host_and_separate_port(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    for host in [
        "smtp",
        "mx-1.internal.",
        "192.0.2.1",
        "2001:db8::1",
        "::ffff:192.0.2.1",
        "fe80::1%en_0",
    ]:
        monkeypatch.setenv("FRAMEOUT_SMTP_HOST", host)
        for mode, value, port in [
            ("starttls", "", 587),
            ("ssl", "", 465),
            ("ssl", " 002525 ", 2525),
        ]:
            monkeypatch.setenv("FRAMEOUT_SMTP_TLS", mode)
            monkeypatch.setenv("FRAMEOUT_SMTP_PORT", value)
            mail = InviteMail.configured()
            assert mail and mail.host == host and mail.port == port


def test_smtp_rejects_combined_addresses_and_url_parts(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    monkeypatch.setenv("FRAMEOUT_SMTP_TLS", "ssl")
    monkeypatch.setenv("FRAMEOUT_SMTP_PORT", "465")
    for host in [
        "private-value:587",
        "private-value:",
        "192.0.2.1:465",
        "[2001:db8::1]",
        "[2001:db8::1]:465",
        "fe80::1%en0:587",
        "smtp://private-value",
        "private-value@mx",
        "mx?private-value",
        "mx#private-value",
        "mx/private-value",
        "mx private-value",
        "mx\\private-value",
    ]:
        monkeypatch.setenv("FRAMEOUT_SMTP_HOST", host)
        with pytest.raises(ValueError, match="FRAMEOUT_SMTP_HOST") as err:
            InviteMail.configured()
        assert "FRAMEOUT_SMTP_PORT" in str(err.value)
        assert host not in str(err.value) and "private-value" not in str(err.value)


def test_smtp_rejects_invalid_ports_without_echoing_input(monkeypatch: pytest.MonkeyPatch) -> None:
    config(monkeypatch)
    for port in ["private-value", "0", "65536", "+587", "1_000"]:
        monkeypatch.setenv("FRAMEOUT_SMTP_PORT", port)
        with pytest.raises(ValueError, match="FRAMEOUT_SMTP_PORT") as err:
            InviteMail.configured()
        assert "private-value" not in str(err.value)


@pytest.mark.parametrize("value", ["0", "-1", "+1", "1.2", "1e0", "8", "２", "private-value"])
def test_invalid_invite_days_fail_at_startup_without_smtp(
    value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("FRAMEOUT_SMTP_HOST", raising=False)
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", value)
    with pytest.raises(ValueError, match="FRAMEOUT_INVITE_DAYS") as err:
        create_app("sqlite://", "internal")
    assert "private-value" not in str(err.value)


def test_invite_lifetime_resend_and_member_privacy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config(monkeypatch)
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", " 001 ")
    db_url = f"sqlite:///{tmp_path / 'teams.sqlite'}"
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    clock = Mock(wraps=datetime)
    created = datetime(2026, 12, 31, 23, 59, 59, tzinfo=UTC)
    clock.now.return_value = created
    monkeypatch.setattr("frameout_api.teams.datetime", clock)
    api = TestClient(create_app(db_url, "internal", tmp_path))
    owner = account(api, "owner@example.test")
    member = account(api, "ann@example.test")
    guest = account(api, "guest@example.test")
    team = api.post("/teams", json={"name": "test"}, headers=owner).json()
    path = "/teams/" + team["id"]
    invites = path + "/invites"
    body = {"email": "guest@example.test"}
    first = api.post(invites, headers=owner, json=body).json()
    api.post(invites, headers=owner, json={"email": "ann@example.test"})
    accepted = api.post(ACCEPT, json={"token": sent[1]}, headers=member)
    assert accepted.status_code == 200 and accepted.json()["invites"] == []
    shown = api.get(path, headers=member)
    assert shown.json()["invites"] == [] and body["email"] not in shown.text
    assert team["invite_days"] == first["invite_days"] == 1
    item = first["invites"][0]
    assert item["email"] == body["email"] and item["expired"] is False
    resend = created + timedelta(minutes=1)
    assert datetime.fromisoformat(item["resend_at"]) == resend
    assert datetime.fromisoformat(item["expires_at"]) == created + timedelta(days=1)
    clock.now.return_value = resend - timedelta(microseconds=1)
    assert api.post(invites, headers=owner, json=body).status_code == 429
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", "3")
    api = TestClient(create_app(db_url, "internal", tmp_path))
    assert api.get(path, headers=owner).json()["invites"] == [item]
    clock.now.return_value = resend
    again = api.post(invites, headers=owner, json=body).json()
    renewed = again["invites"][0]
    assert again["invite_days"] == 3 and renewed["id"] == item["id"]
    assert datetime.fromisoformat(renewed["resend_at"]) == resend + timedelta(minutes=1)
    expires = resend + timedelta(days=3)
    assert datetime.fromisoformat(renewed["expires_at"]) == expires
    assert api.post(ACCEPT, json={"token": sent[0]}, headers=guest).status_code == 404
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", "")
    api = TestClient(create_app(db_url, "internal", tmp_path))
    clock.now.return_value = expires - timedelta(microseconds=1)
    assert api.get(path, headers=owner).json()["invites"] == [renewed]
    clock.now.return_value = expires
    expired = api.get(path, headers=owner).json()
    assert expired["invite_days"] == 7
    assert expired["invites"] == [{**renewed, "expired": True}]
    assert api.post(ACCEPT, json={"token": sent[2]}, headers=guest).status_code == 404
    assert api.get(path, headers=member).json()["invites"] == []


def test_legacy_invite_keeps_seven_days_on_concurrent_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config(monkeypatch)
    monkeypatch.delenv("FRAMEOUT_INVITE_DAYS", raising=False)
    sent: list[str] = []
    monkeypatch.setattr(InviteMail, "send", lambda self, email, team, token: sent.append(token))
    db = tmp_path / "legacy.sqlite"
    url = f"sqlite:///{db}"
    app = create_app(url, "internal", tmp_path)
    api = TestClient(app)
    owner = account(api, "owner@example.test")
    invited = account(api, "legacy@example.test")
    team = api.post("/teams", json={"name": "legacy"}, headers=owner).json()
    path = "/teams/" + team["id"]
    api.post(path + "/invites", headers=owner, json={"email": "legacy@example.test"})
    created = datetime.now(UTC) - timedelta(days=6)
    with app.state.store.session.begin() as session:
        link = session.scalar(select(InviteLink))
        assert link
        link.created_at = created
    app.state.store.engine.dispose()
    with sqlite3.connect(db) as conn:
        conn.execute("ALTER TABLE team_invite_links DROP COLUMN lifetime_days")
        conn.execute("ALTER TABLE team_invites DROP COLUMN nonce")
    monkeypatch.setenv("FRAMEOUT_INVITE_DAYS", "1")
    # Race the migration itself. Route construction uses process-global Pydantic state.
    with ThreadPoolExecutor(max_workers=2) as workers:
        stores = list(workers.map(Store, [url, url]))
    for store in stores:
        with store.session() as session:
            link = session.scalar(select(InviteLink))
            assert link and link.lifetime_days == 7
        store.engine.dispose()
    api = TestClient(create_app(url, "internal", tmp_path))
    details = api.get(path, headers=owner).json()
    invite = details["invites"][0]
    assert team["invite_days"] == 7 and details["invite_days"] == 1
    assert datetime.fromisoformat(invite["expires_at"]) == created + timedelta(days=7)
    assert invite["expired"] is False
    assert api.post(ACCEPT, json={"token": sent[0]}, headers=invited).status_code == 200
