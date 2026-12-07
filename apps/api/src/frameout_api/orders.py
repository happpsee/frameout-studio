"""充值订单：用户选金额和渠道（微信、支付宝）下单，扫码付款，付款成功后余额里多一条充值流水。

到账只认两种消息：支付渠道验过签的回调，或者我们主动去渠道查到的结果。同一笔订单无论收到
几次消息都只入账一次（订单状态从 pending 原子地改成 paid，改成了才记流水）。
"""

from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import ForeignKey, Integer, String, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Mapped, Session, mapped_column, sessionmaker

from .store import Base, Entry, StoreError

# 微信 Native 付款码默认 2 小时失效，过了这个时间还没付的订单就关掉。
ORDER_HOURS = 2


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    # 给支付渠道的商户订单号，也是页面查询用的编号。
    out_trade_no: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount_fen: Mapped[int] = mapped_column(Integer)
    channel: Mapped[str] = mapped_column(String(10))  # wechat | alipay
    status: Mapped[str] = mapped_column(String(10), default="pending")  # pending | paid | closed
    trade_no: Mapped[str] = mapped_column(String(64), default="")  # 渠道自己的交易号
    created_at: Mapped[datetime] = mapped_column(default=lambda: datetime.now(UTC))
    paid_at: Mapped[datetime | None] = mapped_column(default=None)


def _new_trade_no() -> str:
    # 渠道要求 6～32 位字母数字：前缀 + 时间 + 随机数。
    return f"FO{datetime.now(UTC):%Y%m%d%H%M%S}{secrets.token_hex(6)}"


class Orders:
    def __init__(self, session: sessionmaker[Session]) -> None:
        self.session = session

    def create(self, user_id: int, amount_fen: int, channel: str) -> Order:
        with self.session.begin() as db:
            order = Order(
                out_trade_no=_new_trade_no(),
                user_id=user_id,
                amount_fen=amount_fen,
                channel=channel,
            )
            db.add(order)
            db.flush()
            return order

    def of(self, user_id: int, out_trade_no: str) -> Order:
        with self.session() as db:
            order = db.scalar(
                select(Order).where(Order.out_trade_no == out_trade_no, Order.user_id == user_id)
            )
        if not order:
            raise StoreError(404, "NO_ORDER", "没有这笔订单")
        return order

    def paid(self, out_trade_no: str, amount_fen: int, trade_no: str) -> bool:
        """渠道说这笔付了：金额对得上就入账。已经入过账的返回 False，不会重复加钱。"""
        with self.session.begin() as db:
            order = db.scalar(select(Order).where(Order.out_trade_no == out_trade_no))
            if not order:
                raise StoreError(404, "NO_ORDER", "没有这笔订单")
            if order.amount_fen != amount_fen:
                raise StoreError(409, "AMOUNT_MISMATCH", "付款金额和订单不符")
            # 关掉的订单也接受：用户在付款码过期前一刻付了钱，钱还是要到账。
            changed: CursorResult[Any] = db.execute(  # type: ignore[assignment]  # UPDATE 给出行数
                update(Order)
                .where(Order.id == order.id, Order.status != "paid")
                .values(status="paid", trade_no=trade_no[:64], paid_at=datetime.now(UTC))
                .execution_options(synchronize_session=False)
            )
            if changed.rowcount != 1:
                return False
            db.add(
                Entry(
                    user_id=order.user_id,
                    amount_fen=amount_fen,
                    kind="topup",
                    detail=f"{'微信' if order.channel == 'wechat' else '支付宝'}充值",
                )
            )
            return True

    def pending(self, limit: int = 200) -> list[Order]:
        """还在等付款的订单，供定时对账去渠道查。"""
        with self.session() as db:
            return list(
                db.scalars(
                    select(Order).where(Order.status == "pending").order_by(Order.id).limit(limit)
                )
            )

    def close_expired(self) -> int:
        """付款码过期还没付的订单关掉；之后渠道若仍通知已付，paid() 照样入账。"""
        since = datetime.now(UTC) - timedelta(hours=ORDER_HOURS, minutes=10)
        with self.session.begin() as db:
            closed: CursorResult[Any] = db.execute(  # type: ignore[assignment]
                update(Order)
                .where(Order.status == "pending", Order.created_at < since)
                .values(status="closed")
                .execution_options(synchronize_session=False)
            )
            return int(closed.rowcount)
