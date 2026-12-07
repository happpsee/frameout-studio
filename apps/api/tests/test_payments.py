"""充值：下单、回调入账只入一次、金额不符不入账、查单补到账；以及两家 SDK 的验签按真实格式
走一遍（密钥是这里临时生成的，不连任何渠道）。"""

import base64
import json
import os
from collections.abc import Mapping
from urllib.parse import urlencode

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi.testclient import TestClient

from frameout_api.main import create_app
from frameout_api.payments import Ack, Alipay, Paid, WechatPay, channels_from_env
from frameout_api.store import Store

INTERNAL = {"X-Internal-Token": "internal"}


class FakeChannel:
    """记下下过的单；query 按 self.paid 回答；回调体就是 JSON 的 Paid。"""

    name = "wechat"

    def __init__(self) -> None:
        self.paid: dict[str, Paid] = {}

    def create(self, out_trade_no: str, amount_fen: int) -> str:
        return f"weixin://wxpay/{out_trade_no}"

    def query(self, out_trade_no: str) -> Paid | None:
        return self.paid.get(out_trade_no)

    def notice(self, headers: Mapping[str, str], body: bytes) -> Paid | None:
        if headers.get("x-signed") != "yes":
            return None
        return Paid(**json.loads(body))

    def ack(self, ok: bool) -> Ack:
        return Ack(204 if ok else 400, "", "application/json")


def signed_in() -> tuple[TestClient, Store, FakeChannel, dict[str, str]]:
    fake = FakeChannel()
    app = create_app("sqlite://", "internal", channels={"wechat": fake})
    api = TestClient(app)
    made = api.post("/accounts", json={"email": "a@b.co", "password": "12345678"}, headers=INTERNAL)
    me = {**INTERNAL, "Authorization": f"Bearer {made.json()['token']}"}
    return api, app.state.store, fake, me


def test_an_order_is_credited_once_whatever_the_channel_sends() -> None:
    api, store, _, me = signed_in()
    assert api.get("/payments/channels", headers=INTERNAL).json() == {"channels": ["wechat"]}
    # A channel that is not set up cannot take orders.
    off = api.post("/me/orders", json={"amount_fen": 1000, "channel": "alipay"}, headers=me)
    assert off.status_code == 503
    order = api.post("/me/orders", json={"amount_fen": 1000, "channel": "wechat"}, headers=me)
    assert order.status_code == 201
    no = order.json()["order_id"]
    assert order.json()["qr"] == f"weixin://wxpay/{no}"

    notice = json.dumps({"out_trade_no": no, "amount_fen": 1000, "trade_no": "4200"})
    # An unsigned notice is refused and changes nothing.
    refused = api.post("/payments/wechat/notify", content=notice, headers=INTERNAL)
    assert refused.status_code == 400
    assert api.get(f"/me/orders/{no}", headers=me).json()["status"] == "pending"
    # Signed: credited. Sent again (channels do resend): not credited twice.
    for _ in range(2):
        ok = api.post(
            "/payments/wechat/notify", content=notice, headers={**INTERNAL, "x-signed": "yes"}
        )
        assert ok.status_code == 204
    assert api.get(f"/me/orders/{no}", headers=me).json() == {
        "order_id": no,
        "status": "paid",
        "balance_fen": 1000,
    }
    assert [e.detail for e in store.history(1)] == ["微信充值"]


def test_a_wrong_amount_is_not_credited_and_a_lost_notice_is_found_by_asking() -> None:
    api, store, fake, me = signed_in()
    no = api.post("/me/orders", json={"amount_fen": 500, "channel": "wechat"}, headers=me).json()[
        "order_id"
    ]
    wrong = json.dumps({"out_trade_no": no, "amount_fen": 1, "trade_no": "x"})
    api.post("/payments/wechat/notify", content=wrong, headers={**INTERNAL, "x-signed": "yes"})
    assert store.balance(1) == 0
    # The real notice never arrives; the page asking about the order finds it paid.
    fake.paid[no] = Paid(no, 500, "4201")
    assert api.get(f"/me/orders/{no}", headers=me).json()["status"] == "paid"
    assert store.balance(1) == 500
    # Nothing left to reconcile; another user cannot see the order.
    assert api.post("/payments/reconcile", headers=INTERNAL).json() == {"paid": 0, "closed": 0}
    other = api.post(
        "/accounts", json={"email": "c@d.co", "password": "12345678"}, headers=INTERNAL
    )
    them = {**INTERNAL, "Authorization": f"Bearer {other.json()['token']}"}
    assert api.get(f"/me/orders/{no}", headers=them).status_code == 404


def _keys() -> tuple[str, str, rsa.RSAPrivateKey]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    public = (
        key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    return private, public, key


def _sign(key: rsa.RSAPrivateKey, message: str) -> str:
    return base64.b64encode(
        key.sign(message.encode(), padding.PKCS1v15(), hashes.SHA256())
    ).decode()


def test_wechat_pay_notices_are_verified_and_decrypted_by_the_sdk() -> None:
    merchant, _, _ = _keys()
    _, platform_public, platform = _keys()
    apiv3 = "0123456789abcdef0123456789abcdef"
    env = {
        "FRAMEOUT_PUBLIC_URL": "https://frameout.test",
        "FRAMEOUT_WECHATPAY_MCHID": "1900000001",
        "FRAMEOUT_WECHATPAY_APPID": "wx0000000000000001",
        "FRAMEOUT_WECHATPAY_CERT_SERIAL": "ABC123",
        "FRAMEOUT_WECHATPAY_APIV3_KEY": apiv3,
        "FRAMEOUT_WECHATPAY_PRIVATE_KEY": merchant,
        "FRAMEOUT_WECHATPAY_PUBLIC_KEY": platform_public,
        "FRAMEOUT_WECHATPAY_PUBLIC_KEY_ID": "PUB_KEY_ID_01",
    }
    wechat = channels_from_env(env)["wechat"]
    assert isinstance(wechat, WechatPay)
    transaction = {
        "out_trade_no": "FO1",
        "transaction_id": "4200001",
        "trade_state": "SUCCESS",
        "amount": {"total": 3000, "currency": "CNY"},
    }
    nonce = "abcdefghijkl"
    ciphertext = AESGCM(apiv3.encode()).encrypt(
        nonce.encode(), json.dumps(transaction).encode(), b"transaction"
    )
    body = json.dumps(
        {
            "event_type": "TRANSACTION.SUCCESS",
            "resource_type": "encrypt-resource",
            "resource": {
                "algorithm": "AEAD_AES_256_GCM",
                "ciphertext": base64.b64encode(ciphertext).decode(),
                "nonce": nonce,
                "associated_data": "transaction",
            },
        }
    )
    timestamp, header_nonce = "1785125529", "n0nce"
    headers = {
        "wechatpay-timestamp": timestamp,
        "wechatpay-nonce": header_nonce,
        "wechatpay-serial": "PUB_KEY_ID_01",
        "wechatpay-signature-type": "WECHATPAY2-SHA256-RSA2048",
        "wechatpay-signature": _sign(platform, f"{timestamp}\n{header_nonce}\n{body}\n"),
    }
    assert wechat.notice(headers, body.encode()) == Paid("FO1", 3000, "4200001")
    forged = {**headers, "wechatpay-signature": _sign(platform, "something else")}
    assert wechat.notice(forged, body.encode()) is None


def test_alipay_notices_are_verified_by_the_sdk() -> None:
    app_private, _, _ = _keys()
    _, alipay_public, alipay = _keys()
    env = {
        "FRAMEOUT_PUBLIC_URL": "https://frameout.test",
        "FRAMEOUT_ALIPAY_APPID": "2021000000000001",
        "FRAMEOUT_ALIPAY_PRIVATE_KEY": app_private,
        "FRAMEOUT_ALIPAY_PUBLIC_KEY": alipay_public,
    }
    channel = channels_from_env(env)["alipay"]
    assert isinstance(channel, Alipay)
    fields = {
        "app_id": "2021000000000001",
        "out_trade_no": "FO2",
        "trade_no": "2026120722001",
        "trade_status": "TRADE_SUCCESS",
        "total_amount": "30.00",
        "notify_id": "n1",
    }
    # Alipay signs every field but sign and sign_type, sorted, joined as k=v&k=v.
    message = "&".join(f"{k}={v}" for k, v in sorted(fields.items()))
    body = urlencode({**fields, "sign_type": "RSA2", "sign": _sign(alipay, message)}).encode()
    assert channel.notice({}, body) == Paid("FO2", 3000, "2026120722001")
    tampered = body.replace(b"30.00", b"3000.00")
    assert channel.notice({}, tampered) is None


def test_no_public_address_means_no_channels() -> None:
    assert (
        channels_from_env({k: v for k, v in os.environ.items() if k != "FRAMEOUT_PUBLIC_URL"}) == {}
    )
