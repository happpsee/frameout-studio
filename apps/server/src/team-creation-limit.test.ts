import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

const name = 'FRAMEOUT_TEAM_CREATION_LIMIT';

it('forwards the team creation limit to the account service without replacing zero', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const api = compose.split(/^ {2}api:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = api?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_TEAM_CREATION_LIMIT: "${FRAMEOUT_TEAM_CREATION_LIMIT:-}"',
  );
});

it('validates per-account creation limits separately from team seats and SMTP', () => {
  for (const value of ['', ' ', '0', '000', ' 002 ', '9007199254740991']) {
    expect(() => checkIntegrations({}, { [name]: value })).not.toThrow();
  }
  for (const value of [
    '-1',
    '-0',
    '+1',
    '1.5',
    '1e2',
    '６',
    '9007199254740992',
    '1'.repeat(5000),
    'private-value',
  ]) {
    const check = () => checkIntegrations({}, { [name]: value });
    expect(check).toThrow(name);
    expect(check).not.toThrow('private-value');
  }
  expect(() => checkIntegrations({}, { [name]: '0', FRAMEOUT_TEAM_MEMBER_LIMIT: '0' })).toThrow(
    'FRAMEOUT_TEAM_MEMBER_LIMIT',
  );
});
