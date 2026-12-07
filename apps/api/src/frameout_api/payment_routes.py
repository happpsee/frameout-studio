"""充值的接口：可用渠道、下单、查单、渠道回调、定时对账。和别的接口一样只供 BFF 在内网调用；
渠道的回调先到云端 Express（对外的 /api/pay/notify/<渠道>），原样转到这里。
"""

import logging
from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .orders import Orders
from .payments import Channel, Paid
from .store import Store, StoreError, User

log = logging.getLogger("frameout.payments")

# 单笔 1 元到 2000 元。
MIN_FEN, MAX_FEN = 100, 200_000


class Channels(BaseModel):
    channels: list[str]


class OrderIn(BaseModel):
    amount_fen: int = Field(ge=MIN_FEN, le=MAX_FEN)
    channel: Literal["wechat", "alipay"]


class OrderOut(BaseModel):
    order_id: str
    amount_fen: int
    channel: str
    # 二维码里的内容：微信是 weixin:// 链接，支付宝是 https://qr.alipay.com/… 链接。
    qr: str


class OrderState(BaseModel):
    order_id: str
    status: str
    balance_fen: int


class Reconciled(BaseModel):
    paid: int
    closed: int


def payment_routes(
    store: Store,
    orders: Orders,
    channels: dict[str, Channel],
    signed_in: Callable[..., tuple[User, str]],
) -> APIRouter:
    router = APIRouter()
    Me = Annotated[tuple[User, str], Depends(signed_in)]

    def channel(name: str) -> Channel:
        found = channels.get(name)
        if not found:
            raise StoreError(503, "PAYMENT_OFF", "这个支付方式还没开通")
        return found

    def settle(paid: Paid) -> bool:
        try:
            return orders.paid(paid.out_trade_no, paid.amount_fen, paid.trade_no)
        except StoreError as error:
            # 金额不符或订单不存在：不入账，留日志人工核对。
            log.warning("payment %s not credited: %s", paid.out_trade_no, error.code)
            return False

    def ask(channel_: Channel, call: Callable[[], Any]) -> Any:
        try:
            return call()
        except StoreError:
            raise
        except Exception as error:  # 渠道 SDK 抛什么都有：网络、签名、配置
            log.warning("%s failed: %s", channel_.name, type(error).__name__)
            raise StoreError(
                502, "PAYMENT_UNAVAILABLE", "支付渠道暂时连不上，请稍后再试"
            ) from error

    @router.get("/payments/channels")
    def available() -> Channels:
        return Channels(channels=list(channels))

    @router.post("/me/orders", status_code=201)
    def create(body: OrderIn, me: Me) -> OrderOut:
        pay = channel(body.channel)
        order = orders.create(me[0].id, body.amount_fen, body.channel)
        qr = ask(pay, lambda: pay.create(order.out_trade_no, order.amount_fen))
        return OrderOut(
            order_id=order.out_trade_no, amount_fen=order.amount_fen, channel=order.channel, qr=qr
        )

    @router.get("/me/orders/{order_id}")
    def state(order_id: str, me: Me) -> OrderState:
        order = orders.of(me[0].id, order_id)
        if order.status == "pending" and order.channel in channels:
            # 回调可能还没到或丢了：顺手去渠道查一次。
            pay = channels[order.channel]
            paid = ask(pay, lambda: pay.query(order.out_trade_no))
            if paid:
                settle(paid)
                order = orders.of(me[0].id, order_id)
        return OrderState(
            order_id=order.out_trade_no, status=order.status, balance_fen=store.balance(me[0].id)
        )

    @router.post("/payments/{name}/notify")
    async def notify(name: str, request: Request) -> Response:
        pay = channel(name)
        body = await request.body()
        try:
            paid = pay.notice(dict(request.headers), body)
        # 来路不明的回调什么样都可能：读不懂就当验签失败，让渠道重发。
        except Exception as error:  # noqa: BLE001 -- 任何异常都只是"这条回调不认"
            log.warning("%s notice unreadable: %s", name, type(error).__name__)
            paid = None
        if paid is None:
            ack = pay.ack(False)
        else:
            settle(paid)
            # 入账失败（金额不符）也回成功：重发也不会变，留日志人工处理。
            ack = pay.ack(True)
        return Response(ack.body, status_code=ack.status, media_type=ack.media_type)

    @router.post("/payments/reconcile")
    def reconcile() -> Reconciled:
        """定时对账：还没付的订单去渠道查一遍，过期的关掉。"""
        credited = 0
        for order in orders.pending():
            pay = channels.get(order.channel)
            if not pay:
                continue
            try:
                paid = pay.query(order.out_trade_no)
            except Exception as error:  # noqa: BLE001 -- 一笔查不了不该挡住其余的，下次再查
                log.warning("%s query failed: %s", pay.name, type(error).__name__)
                continue
            if paid and settle(paid):
                credited += 1
        return Reconciled(paid=credited, closed=orders.close_expired())

    return router
