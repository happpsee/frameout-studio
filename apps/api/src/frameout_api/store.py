"""帧外账号的数据：用户、登录凭证、余额流水和预扣。

金额一律用"分"（整数）记，避免小数误差。余额 = 流水合计 − 未结的预扣。
一次付费调用先预扣（hold），成功后按实际金额结算，失败则作废，钱不会多扣。
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import (
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    create_engine,
    func,
    inspect,
    select,
    text,
    update,
)
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from sqlalchemy.pool import StaticPool

from .limits import optional_limit

MAX_SESSION_MINUTES = 30 * 24 * 60


def _session_lifetime() -> timedelta:
    minutes = optional_limit("FRAMEOUT_SESSION_MINUTES", MAX_SESSION_MINUTES)
    return timedelta(minutes=minutes or MAX_SESSION_MINUTES)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    password: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class Login(Base):
    """一次登录：只存凭证的哈希，泄露数据库也拿不到可用的凭证。"""

    __tablename__ = "logins"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    expires_at: Mapped[datetime] = mapped_column()


class Identity(Base):
    """企业单点登录的身份（签发方 + sub）对应到哪个用户。"""

    __tablename__ = "identities"
    __table_args__ = (UniqueConstraint("issuer", "subject"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    issuer: Mapped[str] = mapped_column(String(500))
    subject: Mapped[str] = mapped_column(String(255))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)


class PendingSignIn(Base):
    """一次还没回来的企业账号登录：state 对应的 PKCE 校验码和 nonce，只能用一次。"""

    __tablename__ = "pending_sign_ins"
    state: Mapped[str] = mapped_column(String(64), primary_key=True)
    verifier: Mapped[str] = mapped_column(String(128))
    nonce: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column()


class Entry(Base):
    """余额流水：充值为正，扣费为负。"""

    __tablename__ = "entries"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount_fen: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16))  # topup | charge
    detail: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


class Hold(Base):
    """一次付费调用的预扣：open 时占用余额，settled 后变成一条扣费流水。"""

    __tablename__ = "holds"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount_fen: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(10), default="open")  # open | settled | void
    detail: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))
    # 视频是异步任务：提交后记下任务号，出片才结算，失败就作废。
    task: Mapped[str | None] = mapped_column(String(200), index=True, default=None)


class TeamEntry(Base):
    """A transfer in, or a team hold. A linked hold supplies its live status and task."""

    __tablename__ = "team_entries"
    __table_args__ = (UniqueConstraint("user_id", "transfer_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[str] = mapped_column(String(16), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount_fen: Mapped[int] = mapped_column(Integer)
    transfer_id: Mapped[str | None] = mapped_column(String(64))
    hold_id: Mapped[int | None] = mapped_column(ForeignKey("holds.id"), unique=True)
    project_id: Mapped[str | None] = mapped_column(String(64))
    project_title: Mapped[str | None] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))


def team_balance(db: Session, team_id: str) -> int:
    total = db.scalar(
        select(func.sum(TeamEntry.amount_fen))
        .outerjoin(Hold)
        .where(
            TeamEntry.team_id == team_id,
            (TeamEntry.hold_id.is_(None)) | (Hold.status != "void"),
        )
    )
    return int(total or 0)


class StoreError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt${salt.hex()}${digest.hex()}"


# 只用企业账号登录的用户没有密码，邮箱密码登录对他永远不成立。
NO_PASSWORD = "!"


def _check_password(password: str, stored: str) -> bool:
    if not stored.startswith("scrypt$"):
        return False
    _, salt, _digest = stored.split("$")
    return hmac.compare_digest(_hash_password(password, bytes.fromhex(salt)), stored)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Store:
    def __init__(self, url: str) -> None:
        self._session_lifetime = _session_lifetime()
        if url.startswith("sqlite"):
            # One shared connection for an in-memory database (tests), else one per thread.
            memory = url in ("sqlite://", "sqlite:///:memory:")
            self.engine = create_engine(
                url,
                connect_args={"check_same_thread": False},
                **({"poolclass": StaticPool} if memory else {}),
            )
        elif url.startswith(("postgresql://", "postgresql+psycopg://", "postgresql+psycopg2://")):
            # Existing columns are TIMESTAMP WITHOUT TIME ZONE. Write and compare them as UTC,
            # even when PostgreSQL's host timezone differs from the application server.
            self.engine = create_engine(url, connect_args={"options": "-c timezone=UTC"})
        else:
            self.engine = create_engine(url)
        Base.metadata.create_all(self.engine)
        # 早先建的库没有 holds.task：补上这一列，旧数据不动。
        if "task" not in {c["name"] for c in inspect(self.engine).get_columns("holds")}:
            with self.engine.begin() as db:
                db.execute(text("ALTER TABLE holds ADD COLUMN task VARCHAR(200)"))
        # Existing personal tokens have no expiry or enterprise issuance receipt.
        if "api_tokens" in Base.metadata.tables:
            columns = {c["name"] for c in inspect(self.engine).get_columns("api_tokens")}
            with self.engine.begin() as db:
                if "expires_at" not in columns:
                    db.execute(text("ALTER TABLE api_tokens ADD COLUMN expires_at TIMESTAMP"))
                if "request_id" not in columns:
                    db.execute(text("ALTER TABLE api_tokens ADD COLUMN request_id VARCHAR(36)"))
        # Existing links retain their lifetime. Old local invites use a stable fallback revision.
        for table, column, definition in (
            ("film_shares", "expires_at", "TIMESTAMP"),
            ("film_shares", "storage_id", "VARCHAR(64)"),
            ("film_shares", "remaining_parts", "INTEGER"),
            ("team_invite_links", "lifetime_days", "INTEGER NOT NULL DEFAULT 7"),
            ("team_invites", "nonce", "VARCHAR"),
            ("team_members", "nonce", "VARCHAR(32)"),
            ("team_shots", "assignment_active", "BOOLEAN NOT NULL DEFAULT TRUE"),
        ):
            if table not in Base.metadata.tables:
                continue
            if column in {c["name"] for c in inspect(self.engine).get_columns(table)}:
                continue
            with self.engine.begin() as db:
                if db.dialect.name == "postgresql":
                    db.execute(
                        text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} {definition}")
                    )
                else:
                    if db.dialect.name == "sqlite":
                        # SQLite lacks ADD COLUMN IF NOT EXISTS. Serialize the recheck.
                        db.exec_driver_sql("BEGIN IMMEDIATE")
                    if column not in {c["name"] for c in inspect(db).get_columns(table)}:
                        db.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
        self.session = sessionmaker(self.engine, expire_on_commit=False)

    # ---- 账号与登录

    def register(self, email: str, password: str) -> tuple[User, str]:
        email = email.strip().lower()
        with self.session.begin() as db:
            if db.scalar(select(User).where(User.email == email)):
                raise StoreError(409, "EMAIL_TAKEN", "这个邮箱已经注册过，直接登录就行")
            user = User(email=email, password=_hash_password(password))
            db.add(user)
            db.flush()
            return user, self._login(db, user)

    def login(self, email: str, password: str) -> tuple[User, str]:
        with self.session.begin() as db:
            user = db.scalar(select(User).where(User.email == email.strip().lower()))
            if not user or not _check_password(password, user.password):
                raise StoreError(401, "BAD_LOGIN", "邮箱或密码不对")
            return user, self._login(db, user)

    def sign_in_identity(
        self, issuer: str, subject: str, email: str, verified: bool, *, allow_create: bool = True
    ) -> tuple[User, str, bool]:
        """企业账号登录：同一身份总是同一用户；第一次来时按邮箱认人或新建，返回是否新建。

        邮箱经身份提供方验证过，才认作已有的同邮箱账号；没验证过的邮箱若已被占用就拒绝。
        """
        email = email.strip().lower()
        with self.session.begin() as db:
            linked = db.scalar(
                select(Identity).where(Identity.issuer == issuer, Identity.subject == subject)
            )
            if linked:
                user = db.get(User, linked.user_id)
                if user:
                    return user, self._login(db, user), False
            user = db.scalar(select(User).where(User.email == email))
            created = user is None
            if user is not None and not verified:
                raise StoreError(409, "EMAIL_TAKEN", "这个邮箱已有帧外账号，请用邮箱密码登录")
            if user is None:
                if not allow_create:
                    raise StoreError(
                        403,
                        "OIDC_PROVISIONING_DISABLED",
                        "本站已暂停通过企业登录自动创建账号，请联系管理员",
                    )
                user = User(email=email, password=NO_PASSWORD)
                db.add(user)
                db.flush()
            db.add(Identity(issuer=issuer, subject=subject, user_id=user.id))
            return user, self._login(db, user), created

    def _login(self, db: Session, user: User) -> str:
        token = secrets.token_urlsafe(32)
        expires = datetime.now(UTC) + self._session_lifetime
        db.add(Login(token_hash=_token_hash(token), user_id=user.id, expires_at=expires))
        return token

    def logout(self, token: str) -> None:
        with self.session.begin() as db:
            login = db.get(Login, _token_hash(token))
            if login:
                db.delete(login)

    def user(self, user_id: int) -> User:
        with self.session() as db:
            user = db.get(User, user_id)
        if not user:
            raise StoreError(401, "SIGNED_OUT", "账号不存在")
        return user

    def user_of(self, token: str) -> User:
        with self.session() as db:
            login = db.get(Login, _token_hash(token))
            if not login or login.expires_at.replace(tzinfo=UTC) <= datetime.now(UTC):
                raise StoreError(401, "SIGNED_OUT", "登录已过期，请重新登录帧外账号")
            user = db.get(User, login.user_id)
            if not user:
                raise StoreError(401, "SIGNED_OUT", "登录已过期，请重新登录帧外账号")
            return user

    # ---- 余额

    def balance(self, user_id: int) -> int:
        with self.session() as db:
            return self.available(db, user_id)

    def available(self, db: Session, user_id: int) -> int:
        # Both operands must see the same snapshot when a hold is settling concurrently.
        total = select(func.coalesce(func.sum(Entry.amount_fen), 0)).where(Entry.user_id == user_id)
        held = select(func.coalesce(func.sum(Hold.amount_fen), 0)).where(
            Hold.user_id == user_id,
            Hold.status == "open",
            ~select(TeamEntry.id).where(TeamEntry.hold_id == Hold.id).exists(),
        )
        return int(db.scalar(select(total.scalar_subquery() - held.scalar_subquery())) or 0)

    def lock_balance(self, db: Session, user_id: int) -> None:
        # SQLite ignores SELECT FOR UPDATE. Take a write lock before reading in either DB.
        db.execute(update(User).where(User.id == user_id).values(email=User.email))

    def top_up(self, email: str, amount_fen: int, note: str) -> int:
        with self.session.begin() as db:
            user = db.scalar(select(User).where(User.email == email.strip().lower()))
            if not user:
                raise StoreError(404, "NO_USER", "没有这个账号")
            db.add(Entry(user_id=user.id, amount_fen=amount_fen, kind="topup", detail=note[:200]))
            db.flush()
            return self.available(db, user.id)

    def history(self, user_id: int, limit: int = 50) -> list[Entry]:
        with self.session() as db:
            rows = db.scalars(
                select(Entry).where(Entry.user_id == user_id).order_by(Entry.id.desc()).limit(limit)
            )
            return list(rows)

    # ---- 一次付费调用：预扣、结算、作废

    def hold(self, user_id: int, amount_fen: int, detail: str) -> Hold:
        with self.session.begin() as db:
            self.lock_balance(db, user_id)
            if self.available(db, user_id) < amount_fen:
                raise StoreError(402, "LOW_BALANCE", "帧外账号余额不足，请先充值")
            hold = Hold(user_id=user_id, amount_fen=amount_fen, detail=detail[:200])
            db.add(hold)
            db.flush()
            return hold

    def _close(self, db: Session, hold_id: int, status: str) -> Hold | None:
        """把一笔还开着的预扣关掉；同时有两处来关时，只有一处能成，另一处得到 None。"""
        closed: CursorResult[Any] = db.execute(  # type: ignore[assignment]  # UPDATE 给出行数
            update(Hold)
            .where(Hold.id == hold_id, Hold.status == "open")
            .values(status=status)
            .execution_options(synchronize_session=False)
        )
        return db.get(Hold, hold_id) if closed.rowcount == 1 else None

    def settle(self, hold_id: int, amount_fen: int | None) -> int:
        """按实际金额扣费（不超过预扣），返回结算后的余额。"""
        with self.session.begin() as db:
            hold = self._close(db, hold_id, "settled")
            if not hold:
                raise StoreError(409, "HOLD_CLOSED", "这笔预扣已经结算或作废")
            charged = hold.amount_fen if amount_fen is None else min(amount_fen, hold.amount_fen)
            team_entry = db.scalar(select(TeamEntry).where(TeamEntry.hold_id == hold_id))
            if team_entry:
                team_entry.amount_fen = -charged
                db.flush()
                return team_balance(db, team_entry.team_id)
            if charged > 0:
                db.add(
                    Entry(
                        user_id=hold.user_id, amount_fen=-charged, kind="charge", detail=hold.detail
                    )
                )
            db.flush()
            return self.available(db, hold.user_id)

    def void(self, hold_id: int) -> None:
        with self.session.begin() as db:
            self._close(db, hold_id, "void")

    def wait_for_task(self, hold_id: int, task: str) -> None:
        """预扣留着，等这个任务出结果再结算或作废。"""
        with self.session.begin() as db:
            hold = db.get(Hold, hold_id)
            if not hold or hold.status != "open":
                raise StoreError(409, "HOLD_CLOSED", "这笔预扣已经结算或作废")
            hold.task = task[:200]

    def finish_task(self, task: str, ok: bool) -> bool:
        """任务出了结果：成功按预扣金额结算，失败作废。没有等它的预扣时什么也不做。"""
        with self.session() as db:
            hold_id = db.scalar(select(Hold.id).where(Hold.task == task, Hold.status == "open"))
        if hold_id is None:
            return False
        try:
            if ok:
                self.settle(hold_id, None)
            else:
                self.void(hold_id)
        except StoreError:
            return False  # 同时被别处结算了
        return True

    def stale_holds(self, minutes: int, after: int = 0, limit: int = 200) -> list[Hold]:
        """开了这么久还没结的预扣，按编号一页页取：等任务的去查任务，其余的是结算没送到。"""
        since = datetime.now(UTC) - timedelta(minutes=minutes)
        with self.session() as db:
            rows = db.scalars(
                select(Hold)
                .where(Hold.status == "open", Hold.created_at < since, Hold.id > after)
                .order_by(Hold.id)
                .limit(limit)
            )
            return list(rows)

    def owns_task(self, user_id: int, task: str) -> bool:
        """这个任务是不是这个用户用帧外账号提交的。"""
        with self.session() as db:
            found = db.scalar(select(Hold.id).where(Hold.task == task, Hold.user_id == user_id))
            return found is not None
