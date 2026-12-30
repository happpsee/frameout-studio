import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';

const flag = 'FRAMEOUT_FILM_SHARE_MAX_MIB';

it('passes the film size limit to the account service in Compose', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const api = compose.split(/^ {2}api:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = api?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_FILM_SHARE_MAX_MIB: "${FRAMEOUT_FILM_SHARE_MAX_MIB:-}"',
  );
});

it('checks the MP4 size setting even when sharing is disabled', () => {
  const check = (value: string) => () =>
    checkIntegrations({}, { [flag]: value, FRAMEOUT_DISABLE_FILM_SHARING: '1' });
  for (const value of ['', ' 001 ', '120', '250']) expect(check(value)).not.toThrow();
  for (const value of ['0', '-1', '+1', '1.5', '1e2', '251', '５', 'private-value']) {
    expect(check(value)).toThrow(flag);
    expect(check(value)).not.toThrow('private-value');
  }
});
