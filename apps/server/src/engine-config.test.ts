import { expect, it } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';
import { settingsFromEnv } from './config.ts';

const first = 'a'.repeat(32);
const next = 'b'.repeat(32);

for (const [phase, check] of [
  ['preflight', checkIntegrations],
  ['startup', settingsFromEnv],
] as const) {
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
