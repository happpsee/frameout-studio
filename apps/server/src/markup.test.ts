import { readFileSync } from 'node:fs';
import { voiceFen } from '@frameout/shared';
import { expect, it } from 'vitest';
import { priceFen } from './account.ts';
import { settingsFromEnv } from './config.ts';
import { validateTarget } from './relay.ts';

it('passes the operator markup to the app service in Compose', () => {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const app = compose.split(/^ {2}app:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = app?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain('      FRAMEOUT_MARKUP: "${FRAMEOUT_MARKUP:-}"');
});

it('applies the same configured markup to voice and images', () => {
  const { markup, catalog } = settingsFromEnv({ FRAMEOUT_MARKUP: ' 1.5 ' });
  expect(markup).toBe(1.5);
  expect(voiceFen('a'.repeat(100), 'voice_uranus_bigtts', markup)).toBe(5);
  const image = validateTarget(
    {
      provider: 'ark',
      apiKey: 'fake',
      baseUrl: catalog.baseUrls.ark,
      method: 'POST',
      path: '/images/generations',
      body: { model: 'doubao-seedream-5-0-pro-260628', size: '2K', prompt: '雨夜码头' },
    },
    catalog,
  );
  expect(priceFen(image, 'ark', markup)).toBe(90);
});
