import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

it('forwards the registration flag to the account service in Compose', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const api = compose.split(/^ {2}api:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = api?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_DISABLE_REGISTRATION: "${FRAMEOUT_DISABLE_REGISTRATION:-}"',
  );
});

it('validates the registration flag independently of enterprise login', () => {
  const flag = 'FRAMEOUT_DISABLE_REGISTRATION';
  for (const value of ['', '0', '1']) {
    expect(() => checkIntegrations({}, { [flag]: value })).not.toThrow();
  }
  for (const value of ['true', ' 1 ', '01', '2', 'private-value']) {
    const check = () => checkIntegrations({}, { [flag]: value });
    expect(check).toThrow(flag);
    expect(check).not.toThrow('private-value');
  }
  expect(() => checkIntegrations({}, { [flag]: '1', FRAMEOUT_OIDC_ONLY: '1' })).toThrow(
    'FRAMEOUT_OIDC',
  );
});
