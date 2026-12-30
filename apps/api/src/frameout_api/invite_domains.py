"""Site-wide policy for new team invitations and pending invitations at join time."""

import os
import re

from .store import StoreError

_LABEL = re.compile(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?")


class InviteDomains:
    def __init__(self) -> None:
        # Keep validation aligned with checkInviteDomains in tools/cloud-integrations.mts.
        value = os.getenv("FRAMEOUT_TEAM_INVITE_DOMAINS", "").strip(" \t")
        allowed: set[str] = set()
        if value:
            for item in value.split(","):
                domain = item.strip(" \t")
                labels = domain.split(".")
                if (
                    len(domain) > 253
                    or len(labels) < 2
                    or not all(_LABEL.fullmatch(label) for label in labels)
                    or labels[-1].isdigit()
                ):
                    raise ValueError(
                        "FRAMEOUT_TEAM_INVITE_DOMAINS 请用英文逗号分隔完整邮箱域名，"
                        "如 studio.example,partner.example，不支持通配符"
                    )
                allowed.add(domain.lower())
        self.allowed = frozenset(allowed)

    def allows(self, email: str) -> bool:
        return not self.allowed or email.rpartition("@")[2].lower() in self.allowed

    def require(self, email: str) -> None:
        if not self.allows(email):
            raise StoreError(
                403, "INVITE_DOMAIN_BLOCKED", "此邮箱域名不在团队邀请范围内，请联系管理员"
            )
