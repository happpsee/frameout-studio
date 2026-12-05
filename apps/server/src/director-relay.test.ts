import { expect, it, vi } from 'vitest';
import { OFFICIAL_BASE_URLS } from '@frameout/shared';
import { createSettings } from './config.ts';
import { relay } from './relay.ts';

it.each(['openai', 'ark'] as const)(
  'forwards director messages once to the official %s route',
  async provider => {
    const body = { model: 'my-model', messages: [{ role: 'user', content: 'Composition?' }] };
    const upstream = vi
      .fn()
      .mockResolvedValue(Response.json({ choices: [{ message: { content: 'Tilt left.' } }] }));
    const envelope = {
      provider,
      baseUrl: OFFICIAL_BASE_URLS[provider],
      apiKey: 'test-key',
      path: '/chat/completions',
      method: 'POST',
      body,
    };
    const response = await relay(envelope, createSettings(), upstream);
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0][0]).toBe(OFFICIAL_BASE_URLS[provider] + '/chat/completions');
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toEqual(body);
    expect(response.body).not.toContain('test-key');
    expect((await relay({ ...envelope, method: 'GET' }, createSettings(), upstream)).status).toBe(
      400,
    );
    expect(upstream).toHaveBeenCalledTimes(1);
  },
);
