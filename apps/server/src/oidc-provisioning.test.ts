import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

const flag = 'FRAMEOUT_OIDC_DISABLE_PROVISIONING';
const site = {
  FRAMEOUT_OIDC_ISSUER: 'https://idp.example.test',
  FRAMEOUT_OIDC_CLIENT_ID: 'studio',
  FRAMEOUT_OIDC_CLIENT_SECRET: 'local-fixture',
  FRAMEOUT_PUBLIC_URL: 'https://studio.example.test',
};

it('passes the OIDC provisioning policy to the Compose account service', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const api = compose.split(/^ {2}api:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = api?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_OIDC_DISABLE_PROVISIONING: "${FRAMEOUT_OIDC_DISABLE_PROVISIONING:-}"',
  );
});

it('requires complete provider settings only when provisioning is restricted', () => {
  for (const value of ['', '0'])
    expect(() => checkIntegrations({}, { [flag]: value })).not.toThrow();
  for (const value of ['true', ' 1 ', '01', '2', 'private-value']) {
    const check = () => checkIntegrations({}, { ...site, [flag]: value });
    expect(check).toThrow(flag);
    expect(check).not.toThrow('private-value');
  }
  for (const missing of Object.keys(site)) {
    const check = () => checkIntegrations({}, { ...site, [flag]: '1', [missing]: '' });
    expect(check).toThrow(/FRAMEOUT_(OIDC|PUBLIC_URL)/);
    expect(check).not.toThrow('local-fixture');
  }
  for (const restrict of ['0', '1']) {
    expect(() =>
      checkIntegrations({}, { ...site, [flag]: '1', FRAMEOUT_DISABLE_REGISTRATION: restrict }),
    ).not.toThrow();
  }
});
