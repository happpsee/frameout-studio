import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import TopUp from './TopUp';

afterEach(() => vi.unstubAllGlobals());

it('orders, shows the code to scan, and says so once the payment is in', async () => {
  let paid = false;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/payment-channels')) return Response.json({ channels: ['alipay'] });
    if (url.endsWith('/orders') && init?.method === 'POST')
      return Response.json({
        order_id: 'FO1',
        amount_fen: 3000,
        channel: 'alipay',
        qr: 'https://qr.alipay.com/x',
      });
    if (url.endsWith('/orders/FO1'))
      return Response.json({ order_id: 'FO1', status: paid ? 'paid' : 'pending', balance_fen: 0 });
    return Response.json({ email: 'a@b.co', balance_fen: 3000 });
  });
  vi.stubGlobal('fetch', fetch);
  render(<TopUp />);
  await userEvent.click(await screen.findByRole('button', { name: '支付宝充值' }));
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    amount_fen: 3000,
    channel: 'alipay',
  });
  expect(await screen.findByText(/用支付宝扫码付/)).toBeTruthy();
  paid = true;
  // The page asks again within two seconds.
  expect(await screen.findByText('已到账。', {}, { timeout: 3000 })).toBeTruthy();
});
