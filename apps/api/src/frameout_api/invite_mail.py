"""Send invitation links only through an explicitly configured SMTP service."""

import os
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from ipaddress import IPv6Address
from urllib.parse import urlsplit

from .limits import optional_limit
from .store import StoreError

MAX_INVITE_DAYS = 7
EMAIL = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+")


def _smtp_host(host: str) -> bool:
    """Match the host and optional IPv6 interface accepted in tools/cloud-integrations.mts."""
    if re.search(r"[\s/@\\?#\[\]]", host):
        return False
    if ":" not in host:
        return "%" not in host
    address, separator, zone = host.partition("%")
    if separator and not re.fullmatch(r"[A-Za-z0-9_.-]+", zone):
        return False
    try:
        IPv6Address(address)
    except ValueError:
        return False
    return True


@dataclass(frozen=True)
class InviteMail:
    host: str
    port: int
    mode: str
    sender: str
    username: str
    password: str
    public: str
    lifetime_days: int

    @classmethod
    def configured(cls, lifetime_days: int = MAX_INVITE_DAYS) -> "InviteMail | None":
        host = os.getenv("FRAMEOUT_SMTP_HOST", "")
        if not host:
            return None
        if not _smtp_host(host):
            raise ValueError(
                "FRAMEOUT_SMTP_HOST 只填主机名或不带方括号的 IP，端口请填入 FRAMEOUT_SMTP_PORT"
            )
        sender = os.getenv("FRAMEOUT_SMTP_FROM", "")
        mode = os.getenv("FRAMEOUT_SMTP_TLS", "starttls")
        port = optional_limit("FRAMEOUT_SMTP_PORT", 65535) or (465 if mode == "ssl" else 587)
        username = os.getenv("FRAMEOUT_SMTP_USER", "")
        password = os.getenv("FRAMEOUT_SMTP_PASSWORD", "")
        public = os.getenv("FRAMEOUT_PUBLIC_URL", "").rstrip("/")
        url = urlsplit(public)
        if (
            not url.hostname
            or url.username
            or url.password
            or url.query
            or url.fragment
            or url.path
            or (
                url.scheme != "https"
                and not (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1"})
            )
            or not EMAIL.fullmatch(sender)
            or bool(username) != bool(password)
            or (
                mode not in {"ssl", "starttls"}
                and not (mode == "local" and host in {"localhost", "127.0.0.1"} and not username)
            )
        ):
            raise ValueError("检查 FRAMEOUT_PUBLIC_URL 和邀请邮件 SMTP 配置")
        return cls(host, port, mode, sender, username, password, public, lifetime_days)

    def send(self, email: str, team: str, token: str) -> None:
        message = EmailMessage()
        message["Subject"] = "帧外 FRAMEOUT 团队邀请"
        message["From"] = self.sender
        message["To"] = email
        url = f"{self.public}/#/join/{token}"
        message.set_content(
            f"你收到了帧外团队「{team}」的邀请。\n\n"
            f"请在 {self.lifetime_days} 天内打开下方链接，用收件邮箱登录并确认加入。\n"
            f"还没有账号且注册入口未开放时，请联系管理员。\n\n{url}\n\n"
            "链接仅供你本人使用。如不认识邀请方，请忽略这封邮件。\n"
        )
        context = ssl.create_default_context()
        try:
            client: smtplib.SMTP
            if self.mode == "ssl":
                client = smtplib.SMTP_SSL(
                    self.host,
                    self.port,
                    local_hostname=urlsplit(self.public).hostname,
                    timeout=8,
                    context=context,
                )
            else:
                client = smtplib.SMTP(
                    self.host, self.port, local_hostname=urlsplit(self.public).hostname, timeout=8
                )
            with client:
                if self.mode == "starttls":
                    client.starttls(context=context)
                if self.username:
                    client.login(self.username, self.password)
                client.send_message(message, from_addr=self.sender, to_addrs=[email])
        except (OSError, smtplib.SMTPException, ValueError):
            raise StoreError(
                502, "INVITE_MAIL_FAILED", "邀请邮件发送失败，请检查邮件配置，稍后重新邀请"
            ) from None
