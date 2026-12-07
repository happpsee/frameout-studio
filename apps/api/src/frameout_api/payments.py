"""支付渠道：微信支付 Native（扫码）和支付宝当面付（扫码）。签名、验签、加解密都交给官方推荐
的社区 SDK（wechatpayv3、python-alipay-sdk），这里只把它们包成同一个样子：

- create：下单，拿到二维码里的内容（页面把它画成二维码）；
- query：主动去渠道查这笔付了没有；
- notice：渠道回调来了，验签后读出哪笔、付了多少；验签失败返回 None。

商户号、密钥都从环境变量读；某个渠道没配全就不出现在可选渠道里，配好重启即可收款。
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

SUBJECT = "帧外余额充值"


@dataclass(frozen=True)
class Paid:
    out_trade_no: str
    amount_fen: int
    trade_no: str


@dataclass(frozen=True)
class Ack:
    """回给渠道的应答：各家要的格式不同。"""

    status: int
    body: str
    media_type: str


class PaymentError(Exception):
    """渠道拒绝了请求或没有回应。"""


class Channel(Protocol):
    name: str

    def create(self, out_trade_no: str, amount_fen: int) -> str: ...

    def query(self, out_trade_no: str) -> Paid | None: ...

    def notice(self, headers: Mapping[str, str], body: bytes) -> Paid | None: ...

    def ack(self, ok: bool) -> Ack: ...


def _read(env: Mapping[str, str], name: str) -> str:
    """密钥类配置既可以直接给内容，也可以给文件路径（NAME_FILE）。"""
    if env.get(name):
        return env[name]
    path = env.get(name + "_FILE")
    return Path(path).read_text() if path else ""


class WechatPay:
    """微信支付 APIv3，Native 下单。验回调用微信支付公钥（新商户）或平台证书目录。"""

    name = "wechat"

    def __init__(self, env: Mapping[str, str], notify_url: str) -> None:
        self._env = env
        self._notify_url = notify_url
        self._client: Any = None

    @staticmethod
    def configured(env: Mapping[str, str]) -> bool:
        needed = ["MCHID", "APPID", "CERT_SERIAL", "APIV3_KEY"]
        return all(env.get(f"FRAMEOUT_WECHATPAY_{n}") for n in needed) and bool(
            _read(env, "FRAMEOUT_WECHATPAY_PRIVATE_KEY")
        )

    def _pay(self) -> Any:
        # 用平台证书时初始化要联网下载证书，所以第一次用到才建。
        if self._client is None:
            from wechatpayv3 import WeChatPay, WeChatPayType

            env = self._env
            public_key = _read(env, "FRAMEOUT_WECHATPAY_PUBLIC_KEY") or None
            self._client = WeChatPay(
                wechatpay_type=WeChatPayType.NATIVE,
                mchid=env["FRAMEOUT_WECHATPAY_MCHID"],
                private_key=_read(env, "FRAMEOUT_WECHATPAY_PRIVATE_KEY"),
                cert_serial_no=env["FRAMEOUT_WECHATPAY_CERT_SERIAL"],
                appid=env["FRAMEOUT_WECHATPAY_APPID"],
                apiv3_key=env["FRAMEOUT_WECHATPAY_APIV3_KEY"],
                notify_url=self._notify_url,
                cert_dir=env.get("FRAMEOUT_WECHATPAY_CERT_DIR"),
                public_key=public_key,
                public_key_id=env.get("FRAMEOUT_WECHATPAY_PUBLIC_KEY_ID") if public_key else None,
                timeout=(10, 30),
            )
        return self._client

    def create(self, out_trade_no: str, amount_fen: int) -> str:
        code, message = self._pay().pay(
            description=SUBJECT,
            out_trade_no=out_trade_no,
            amount={"total": amount_fen, "currency": "CNY"},
        )
        reply = json.loads(message or "{}")
        if code != 200 or not reply.get("code_url"):
            raise PaymentError(reply.get("message") or f"微信支付下单失败（{code}）")
        return str(reply["code_url"])

    @staticmethod
    def _paid(transaction: Mapping[str, Any]) -> Paid | None:
        if transaction.get("trade_state") != "SUCCESS":
            return None
        return Paid(
            out_trade_no=str(transaction["out_trade_no"]),
            amount_fen=int(transaction["amount"]["total"]),
            trade_no=str(transaction.get("transaction_id", "")),
        )

    def query(self, out_trade_no: str) -> Paid | None:
        code, message = self._pay().query(out_trade_no=out_trade_no)
        if code != 200:
            return None
        return self._paid(json.loads(message))

    def notice(self, headers: Mapping[str, str], body: bytes) -> Paid | None:
        # SDK 按 Wechatpay-* 头验签，再用 APIv3 密钥解开 resource；任何一步不对都得到空。
        data = self._pay().callback({k.title(): v for k, v in headers.items()}, body)
        if not data or data.get("event_type") != "TRANSACTION.SUCCESS":
            return None
        return self._paid(data["resource"])

    def ack(self, ok: bool) -> Ack:
        # 成功回 204 即可；失败回 4xx/5xx 和 FAIL，微信会按间隔重发。
        if ok:
            return Ack(204, "", "application/json")
        return Ack(400, json.dumps({"code": "FAIL", "message": "验签失败"}), "application/json")


class Alipay:
    """支付宝当面付（扫码支付）：预下单拿到二维码，异步通知按支付宝公钥验签。"""

    name = "alipay"

    def __init__(self, env: Mapping[str, str], notify_url: str) -> None:
        self._env = env
        self._notify_url = notify_url
        self._client: Any = None

    @staticmethod
    def configured(env: Mapping[str, str]) -> bool:
        return bool(
            env.get("FRAMEOUT_ALIPAY_APPID")
            and _read(env, "FRAMEOUT_ALIPAY_PRIVATE_KEY")
            and _read(env, "FRAMEOUT_ALIPAY_PUBLIC_KEY")
        )

    def _pay(self) -> Any:
        if self._client is None:
            from alipay import AliPay

            env = self._env
            self._client = AliPay(
                appid=env["FRAMEOUT_ALIPAY_APPID"],
                app_notify_url=self._notify_url,
                app_private_key_string=_read(env, "FRAMEOUT_ALIPAY_PRIVATE_KEY"),
                alipay_public_key_string=_read(env, "FRAMEOUT_ALIPAY_PUBLIC_KEY"),
                sign_type="RSA2",
                # 沙箱环境：FRAMEOUT_ALIPAY_SANDBOX=1。
                debug=env.get("FRAMEOUT_ALIPAY_SANDBOX") == "1",
            )
        return self._client

    def create(self, out_trade_no: str, amount_fen: int) -> str:
        reply = self._pay().api_alipay_trade_precreate(
            subject=SUBJECT,
            out_trade_no=out_trade_no,
            total_amount=f"{amount_fen / 100:.2f}",
            notify_url=self._notify_url,
        )
        if reply.get("code") != "10000" or not reply.get("qr_code"):
            raise PaymentError(reply.get("sub_msg") or reply.get("msg") or "支付宝下单失败")
        return str(reply["qr_code"])

    @staticmethod
    def _paid(data: Mapping[str, Any]) -> Paid | None:
        if data.get("trade_status") not in ("TRADE_SUCCESS", "TRADE_FINISHED"):
            return None
        return Paid(
            out_trade_no=str(data["out_trade_no"]),
            amount_fen=round(float(data["total_amount"]) * 100),
            trade_no=str(data.get("trade_no", "")),
        )

    def query(self, out_trade_no: str) -> Paid | None:
        reply = self._pay().api_alipay_trade_query(out_trade_no=out_trade_no)
        return self._paid(reply) if reply.get("code") == "10000" else None

    def notice(self, headers: Mapping[str, str], body: bytes) -> Paid | None:
        from urllib.parse import parse_qsl

        data = dict(parse_qsl(body.decode("utf-8"), keep_blank_values=True))
        signature = data.pop("sign", "")
        if not signature or data.get("app_id") != self._env["FRAMEOUT_ALIPAY_APPID"]:
            return None
        if not self._pay().verify(data, signature):
            return None
        return self._paid(data)

    def ack(self, ok: bool) -> Ack:
        # 支付宝只认纯文本 success；别的内容会让它按间隔重发。
        return Ack(200, "success" if ok else "fail", "text/plain")


def channels_from_env(env: Mapping[str, str] | None = None) -> dict[str, Channel]:
    """配全了的渠道。回调地址 = 对外地址 + /api/pay/notify/<渠道>（由云端 Express 转进来）。"""
    env = env if env is not None else os.environ
    public = env.get("FRAMEOUT_PUBLIC_URL", "").rstrip("/")
    if not public:
        return {}
    found: dict[str, Channel] = {}
    if WechatPay.configured(env):
        found["wechat"] = WechatPay(env, f"{public}/api/pay/notify/wechat")
    if Alipay.configured(env):
        found["alipay"] = Alipay(env, f"{public}/api/pay/notify/alipay")
    return found
