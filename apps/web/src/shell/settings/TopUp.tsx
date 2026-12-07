// 充值: pick an amount and WeChat Pay or Alipay, scan the code with the phone, and the balance
// goes up once the cloud hears the payment went through. The page asks every two seconds.
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { formatYuan } from '../../core/generation/pricing';
import { msg } from '../../i18n';
import { accountCall, refreshAccount } from './account';

const AMOUNTS_YUAN = [10, 30, 100, 300];
type Channel = 'wechat' | 'alipay';
type Order = { order_id: string; amount_fen: number; channel: Channel; qr: string };
type OrderState = { status: 'pending' | 'paid' | 'closed' };

const channelLabel = (channel: Channel) =>
  channel === 'wechat' ? msg('微信', 'WeChat Pay') : msg('支付宝', 'Alipay');

export default function TopUp() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [yuan, setYuan] = useState(AMOUNTS_YUAN[1]);
  const [order, setOrder] = useState<Order | null>(null);
  const [status, setStatus] = useState<OrderState['status'] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    accountCall<{ channels: Channel[] }>('/payment-channels')
      .then(found => setChannels(found.channels))
      .catch(() => setChannels([]));
  }, []);

  useEffect(() => {
    if (!order || status !== 'pending') return;
    const timer = setInterval(() => {
      accountCall<OrderState>(`/orders/${order.order_id}`)
        .then(state => {
          setStatus(state.status);
          if (state.status === 'paid') void refreshAccount();
        })
        .catch(() => {
          /* Asked again in two seconds. */
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [order, status]);

  if (!channels) return null;
  if (!channels.length)
    return (
      <small className="fo-topup-off">{msg('在线充值还没开通。', 'Top-up is not open yet.')}</small>
    );

  const pay = (channel: Channel) => {
    setError('');
    accountCall<Order>('/orders', {
      method: 'POST',
      body: JSON.stringify({ amount_fen: yuan * 100, channel }),
    })
      .then(made => {
        setOrder(made);
        setStatus('pending');
      })
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : msg('没能下单', 'Could not order')),
      );
  };

  if (order && status === 'pending')
    return (
      <div className="fo-topup-pay">
        <QRCodeSVG value={order.qr} size={160} marginSize={2} />
        <span>
          {msg(
            `用${channelLabel(order.channel)}扫码付 ${formatYuan(order.amount_fen / 100)}`,
            `Scan with ${channelLabel(order.channel)} to pay ${formatYuan(order.amount_fen / 100)}`,
          )}
        </span>
        <small>{msg('付款后余额会自动更新。', 'The balance updates once paid.')}</small>
        <button type="button" onClick={() => setOrder(null)}>
          {msg('取消', 'Cancel')}
        </button>
      </div>
    );

  return (
    <div className="fo-topup">
      {status === 'paid' && <small role="status">{msg('已到账。', 'Paid.')}</small>}
      {status === 'closed' && (
        <small role="status">{msg('付款码已过期。', 'The code expired.')}</small>
      )}
      <div role="radiogroup" aria-label={msg('充值金额', 'Amount')}>
        {AMOUNTS_YUAN.map(amount => (
          <button
            key={amount}
            type="button"
            role="radio"
            aria-checked={yuan === amount}
            onClick={() => setYuan(amount)}
          >
            {formatYuan(amount)}
          </button>
        ))}
      </div>
      <div className="fo-account-actions">
        {channels.map(channel => (
          <button key={channel} type="button" className="is-primary" onClick={() => pay(channel)}>
            {msg(`${channelLabel(channel)}充值`, `Top up with ${channelLabel(channel)}`)}
          </button>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
