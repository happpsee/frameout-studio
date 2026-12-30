import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

function checkMail(host: string, port = '') {
  return () =>
    checkIntegrations(
      {},
      {
        FRAMEOUT_SMTP_FROM: 'invite@example.test',
        FRAMEOUT_SMTP_HOST: host,
        FRAMEOUT_SMTP_PORT: port,
      },
    );
}

it('accepts SMTP service names, private addresses and bare IPv6 with a separate port', () => {
  for (const host of [
    'smtp',
    'mx-1.internal.',
    '192.0.2.1',
    '2001:db8::1',
    '::ffff:192.0.2.1',
    'fe80::1%en_0',
  ]) {
    expect(checkMail(host)).not.toThrow();
    expect(checkMail(host, ' 002525 ')).not.toThrow();
  }
});

it('rejects combined SMTP addresses and URL components without echoing them', () => {
  for (const host of [
    'private-value:587',
    'private-value:',
    '192.0.2.1:465',
    '[2001:db8::1]',
    '[2001:db8::1]:465',
    'fe80::1%en0:587',
    'smtp://private-value',
    'private-value@mx',
    'mx?private-value',
    'mx#private-value',
    'mx/private-value',
    'mx private-value',
    'mx\\private-value',
  ]) {
    const check = checkMail(host);
    expect(check).toThrow('FRAMEOUT_SMTP_HOST');
    expect(check).toThrow('FRAMEOUT_SMTP_PORT');
    expect(check).not.toThrow(/private-value|192\.0|2001:db8|fe80/);
  }
});

it('rejects invalid SMTP ports without echoing the value', () => {
  for (const port of ['private-value', '0', '65536', '+587', '1_000']) {
    const check = checkMail('smtp', port);
    expect(check).toThrow('FRAMEOUT_SMTP_PORT');
    expect(check).not.toThrow('private-value');
  }
});
