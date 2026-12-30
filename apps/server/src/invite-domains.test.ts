import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

const flag = 'FRAMEOUT_TEAM_INVITE_DOMAINS';
it('passes invitation domains to the account service in Compose', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const api = compose.split(/^ {2}api:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = api?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_TEAM_INVITE_DOMAINS: "${FRAMEOUT_TEAM_INVITE_DOMAINS:-}"',
  );
});

it('checks exact email domains before startup without requiring SMTP or echoing configuration', () => {
  for (const value of [
    '',
    '  ',
    'studio.test',
    '  STUDIO.test , dept.partner.test, studio.test  ',
    'xn--studio.example',
    'a'.repeat(63) + '.test',
  ])
    expect(() => checkIntegrations({}, { [flag]: value })).not.toThrow();
  for (const value of [
    'user@studio.test',
    '*.studio.test',
    'studio.test,',
    ',studio.test',
    'studio.test,,dev.test',
    'studio.test ,  ,dev.test',
    'studio',
    'studio..test',
    'studio.test.',
    'vendor..example',
    '127.0.0.1',
    '_mail.test',
    'host.test:443',
    'example.test\n',
    '企业.test',
    'https://private.test',
    '-test.org',
    'team-.example',
    'x'.repeat(64) + '.test',
    'abc.'.repeat(63) + 'org',
  ]) {
    const check = () => checkIntegrations({}, { [flag]: value });
    expect(check).toThrow(flag);
    expect(check).not.toThrow('private.test');
  }
});
