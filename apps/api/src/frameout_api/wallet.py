"""Team balances and lifetime spending caps in fen. One transaction per transfer or reserve."""

from datetime import UTC, datetime

from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from .store import Entry, Hold, Store, StoreError, TeamEntry, User, team_balance
from .teams import Allowance, Member, Team, lock_team


class TeamBilling(BaseModel):
    user_id: int = Field(gt=0, strict=True)
    team_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,16}$")
    project_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    project_title: str = Field(min_length=1, max_length=120)


class Spending(BaseModel):
    membership_id: str
    user_id: int
    email: str
    limit_fen: int | None
    spent_fen: int
    held_fen: int


class ProjectTotal(BaseModel):
    user_id: int
    email: str
    project_id: str
    project_title: str
    spent_fen: int
    held_fen: int


class Line(BaseModel):
    id: int
    user_id: int
    email: str
    project_id: str | None
    project_title: str | None
    amount_fen: int
    status: str
    detail: str
    created_at: datetime


class Statement(BaseModel):
    balance_fen: int
    members: list[Spending]
    projects: list[ProjectTotal]
    entries: list[Line]


def member(db: Session, team: str, user: int, *, owner: bool = False) -> Member:
    row = db.get(Member, (team, user))
    if not row:
        raise StoreError(404, "NO_TEAM", "团队不存在或你已不在团队中")
    if owner and row.role != "owner":
        raise StoreError(403, "OWNER_ONLY", "只有团队创建者可以转入余额和设置额度")
    return row


class Wallet:
    def __init__(self, store: Store) -> None:
        self.store = store

    def transfer(self, team: str, owner: int, amount: int, request_id: str) -> None:
        with self.store.session.begin() as db:
            lock_team(db, team)
            member(db, team, owner, owner=True)
            self.store.lock_balance(db, owner)
            prior = db.scalar(
                select(TeamEntry).where(
                    TeamEntry.user_id == owner, TeamEntry.transfer_id == request_id
                )
            )
            if prior:
                if prior.team_id != team or prior.amount_fen != amount:
                    raise StoreError(409, "TRANSFER_CONFLICT", "请核对原转入记录")
                return
            if amount <= 0 or self.store.available(db, owner) < amount:
                raise StoreError(402, "LOW_BALANCE", "个人可用余额不足，请先充值")
            name = db.scalar(select(Team.name).where(Team.id == team))
            db.add(
                Entry(user_id=owner, amount_fen=-amount, kind="team", detail=f"转入团队 · {name}")
            )
            db.add(
                TeamEntry(team_id=team, user_id=owner, amount_fen=amount, transfer_id=request_id)
            )

    def allow(
        self, team: str, owner: int, user: int, limit: int, expected: str | None = None
    ) -> None:
        with self.store.session.begin() as db:
            lock_team(db, team)
            member(db, team, owner, owner=True)
            person = member(db, team, user)
            person.check_membership(expected)
            if person.role == "owner":
                raise StoreError(409, "OWNER_NO_LIMIT", "创建者只受团队可用余额限制")
            db.merge(Allowance(team_id=team, user_id=user, limit_fen=limit))

    def reserve(self, user: int, billing: TeamBilling, amount: int, detail: str) -> tuple[int, int]:
        if billing.user_id != user:
            raise StoreError(403, "WRONG_ACCOUNT", "当前账号与提交任务的账号不符")
        team = billing.team_id
        with self.store.session.begin() as db:
            lock_team(db, team)
            actor = member(db, team, user)
            if actor.role != "owner":
                cap = db.get(Allowance, (team, user))
                used = db.scalar(
                    select(func.sum(-TeamEntry.amount_fen))
                    .join(Hold)
                    .where(
                        TeamEntry.team_id == team, TeamEntry.user_id == user, Hold.status != "void"
                    )
                )
                if not cap or int(used or 0) + amount > cap.limit_fen:
                    raise StoreError(402, "TEAM_LIMIT", "团队额度不足，请联系创建者调整")
            balance = team_balance(db, team)
            if amount < 0 or amount > balance:
                raise StoreError(402, "TEAM_BALANCE", "团队可用余额不足，请联系创建者转入")
            hold = Hold(user_id=user, amount_fen=amount, detail=detail)
            db.add(hold)
            db.flush()
            db.add(
                TeamEntry(
                    team_id=team,
                    user_id=user,
                    amount_fen=-amount,
                    hold_id=hold.id,
                    project_id=billing.project_id,
                    project_title=billing.project_title,
                )
            )
            return hold.id, balance - amount

    def statement(self, team: str, user: int) -> Statement:
        with self.store.session() as db:
            owner = member(db, team, user).role == "owner"
            visibility = TeamEntry.team_id == team
            members = select(Member, User.email).join(User).where(Member.team_id == team)
            if not owner:
                visibility = visibility & (TeamEntry.user_id == user)
                members = members.where(Member.user_id == user)
            limits = {
                row.user_id: row.limit_fen
                for row in db.scalars(select(Allowance).where(Allowance.team_id == team))
            }
            totals = {
                person.user_id: Spending(
                    user_id=person.user_id,
                    membership_id=person.membership_id,
                    email=email,
                    spent_fen=0,
                    held_fen=0,
                    limit_fen=None if person.role == "owner" else limits.get(person.user_id, 0),
                )
                for person, email in db.execute(members)
            }
            # Project ids are scoped to a member. A rename must not split its totals.
            grouped = db.execute(
                select(
                    TeamEntry.user_id,
                    TeamEntry.project_id,
                    User.email,
                    func.sum(case((Hold.status == "settled", -TeamEntry.amount_fen), else_=0)),
                    func.sum(case((Hold.status == "open", -TeamEntry.amount_fen), else_=0)),
                    func.max(TeamEntry.id),
                )
                .select_from(TeamEntry)
                .join(Hold)
                .join(User, User.id == TeamEntry.user_id)
                .where(visibility, Hold.status != "void")
                .group_by(TeamEntry.user_id, TeamEntry.project_id, User.email)
                .order_by(func.max(TeamEntry.id).desc())
            ).all()
            titles = dict(
                db.execute(
                    select(TeamEntry.id, TeamEntry.project_title).where(
                        TeamEntry.id.in_([row[5] for row in grouped])
                    )
                ).all()
            )
            projects = []
            for uid, pid, email, spent, held, latest in grouped:
                if uid in totals:
                    totals[uid].spent_fen += spent
                    totals[uid].held_fen += held
                projects.append(
                    ProjectTotal(
                        user_id=uid,
                        email=email,
                        project_id=pid,
                        project_title=titles[latest] or pid,
                        spent_fen=spent,
                        held_fen=held,
                    )
                )
            entries = [
                Line(
                    id=entry.id,
                    user_id=entry.user_id,
                    email=email,
                    project_id=entry.project_id,
                    project_title=entry.project_title,
                    amount_fen=entry.amount_fen,
                    status=hold.status if hold else "transfer",
                    detail=hold.detail if hold else "转入团队",
                    created_at=entry.created_at.replace(tzinfo=UTC),
                )
                for entry, email, hold in db.execute(
                    select(TeamEntry, User.email, Hold)
                    .select_from(TeamEntry)
                    .join(User)
                    .outerjoin(Hold, TeamEntry.hold_id == Hold.id)
                    .where(visibility)
                    .order_by(TeamEntry.id.desc())
                    .limit(50)
                )
            ]
            return Statement(
                balance_fen=team_balance(db, team),
                members=list(totals.values()),
                projects=projects,
                entries=entries,
            )
