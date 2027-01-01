import fs from 'node:fs/promises';
import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';
import { settingsFromEnv } from './config.ts';

const capacity = 'FRAMEOUT_API_MAX_ACTIVE';

it('forwards the engine capacity to app and accepts optional non-negative whole numbers', async () => {
  const compose = await fs.readFile(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const app = compose.split(/^ {2}app:$/m)[1]?.split(/^ {2}\S/m)[0];
  expect(app).toContain('FRAMEOUT_API_MAX_ACTIVE: "${FRAMEOUT_API_MAX_ACTIVE:-}"');
  expect(settingsFromEnv({}).apiMaxActive).toBeNull();
  for (const value of ['', ' ', ' 0 ', '0012', '9007199254740991']) {
    expect(settingsFromEnv({ [capacity]: value }).apiMaxActive).toBe(
      value.trim() ? Number(value) : null,
    );
    expect(() => checkIntegrations({ [capacity]: value })).not.toThrow();
  }
});

const first = 'a'.repeat(32);
const next = 'b'.repeat(32);

for (const [phase, check] of [
  ['preflight', checkIntegrations],
  ['startup', settingsFromEnv],
] as const) {
  it(phase + ' rejects malformed shared capacity without echoing configuration', () => {
    for (const value of [
      '-1',
      '+1',
      '1.5',
      '2e3',
      '0x10',
      '２',
      '9007199254740992',
      'private-value',
    ]) {
      const read = () => check({ [capacity]: value });
      expect(read).toThrow(capacity);
      expect(read).not.toThrow('private-value');
    }
  });

  it(phase + ' rejects a static token assigned to different callers in either order', () => {
    for (const pair of [`studio:${first},review:${first}`, `review:${first}, studio : ${first} `]) {
      const read = () => check({ FRAMEOUT_API_TOKENS: pair });
      expect(read).toThrow('FRAMEOUT_API_TOKENS');
      expect(read).not.toThrow(/studio|review|a{32}/);
    }
  });

  it(phase + ' rejects extra separators instead of silently truncating a token', () => {
    for (const suffix of ['', 'private-value']) {
      const read = () => check({ FRAMEOUT_API_TOKENS: `studio:${first}:${suffix}` });
      expect(read).toThrow('FRAMEOUT_API_TOKENS');
      expect(read).not.toThrow(/studio|private-value|a{32}/);
    }
  });
}

it('keeps rotation, duplicate entries for the same caller and surrounding spaces working', () => {
  const env = { FRAMEOUT_API_TOKENS: `studio:${first}, studio : ${first} ,studio:${next}` };
  expect(() => checkIntegrations(env)).not.toThrow();
  expect(settingsFromEnv(env).apiTokens).toEqual({ [first]: 'studio', [next]: 'studio' });
});
