import http from 'node:http';
import { it, expect, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { voiceBilling } from './voice-billing.ts';

const cloud = createSettings({
  voicePlatformKey: 'platform',
  markup: 1.2,
  accountApi: { url: 'http://accounts', token: 'internal' },
});
const voice = 'multi_male_m191_v3_uranus_bigtts';
const text = '分'.repeat(28);
const line = { text, voice, rate: 0 };
const auth = 'Bearer session';
const ok = () =>
  new Response(
    '{"event":"ready"}\n{"event":"audio","audio":"SUQz"}\n{"event":"final","is_final":true,"reason":"TTS_STREAM_FINAL_REASON_CLOSED"}',
  );
const hold = () => Response.json({ hold_id: 4 }, { status: 201 });

it('quotes, holds by character, synthesizes once with only the platform key, then settles', async () => {
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(hold())
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(Response.json({}));
  const server = http.createServer(createApp(cloud, { fetch: upstream }));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/voice';
  try {
    expect(await (await fetch(base + '/rate')).json()).toEqual({ markup: 1.2 });
    const reply = await fetch(base, {
      method: 'POST',
      headers: {
        authorization: auth,
        'x-frameout-voice-key': 'ignore',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ...line, account: true, quoted: 2 }),
    });
    expect(await reply.text()).toBe('ID3');
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([
      'http://accounts/holds',
      'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/' + voice + '/streaming',
      'http://accounts/holds/4/settle',
    ]);
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toEqual({
      amount_fen: 2,
      detail: '配音 · 56 个计费字符',
    });
    expect(upstream.mock.calls[0][1].headers.authorization).toBe(auth);
    expect(upstream.mock.calls[1][1].headers).toEqual({
      'X-Api-Key': 'platform',
      'Content-Type': 'application/json',
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('rejects missing login, quote changes and insufficient balance before generation', async () => {
  const backend = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: { code: 'LOW_BALANCE' } }, { status: 402 }));
  const synth = vi.fn();
  const billing = voiceBilling(cloud, backend);
  expect(await billing.charge(line, 2, undefined, synth)).toMatchObject({ status: 401 });
  expect(await billing.charge(line, 1, auth, synth)).toMatchObject({ status: 409 });
  expect(await billing.charge(line, 2, auth, synth)).toMatchObject({ status: 402 });
  expect(backend).toHaveBeenCalledOnce();
  expect(synth).not.toHaveBeenCalled();
});

it('voids failed holds and never resubmits when settlement is uncertain', async () => {
  for (const success of [true, false]) {
    const backend = vi
      .fn()
      .mockResolvedValueOnce(hold())
      .mockResolvedValueOnce(new Response(null, { status: success ? 503 : 204 }));
    const synth = vi.fn().mockImplementation(async () => {
      if (success) return Buffer.from('ok');
      throw new Error('private');
    });
    const result = await voiceBilling(cloud, backend).charge(line, 2, auth, synth);
    expect(backend.mock.calls[1][0]).toBe(
      'http://accounts/holds/4/' + (success ? 'settle' : 'void'),
    );
    expect(synth).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ status: 502 });
    expect(JSON.stringify(result)).not.toContain('private');
  }
});

it('a desktop forwards the quote and account authorization only to its cloud', async () => {
  const backend = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ markup: 1.2 }))
    .mockResolvedValueOnce(new Response('ID3', { headers: { 'content-type': 'audio/mpeg' } }));
  const billing = voiceBilling(createSettings({ cloudUrl: 'https://cloud.example' }), backend);
  expect(await billing.price()).toEqual({ markup: 1.2 });
  expect(await billing.charge(line, 2, auth, vi.fn())).toEqual(Buffer.from('ID3'));
  expect(backend.mock.calls[1][0]).toBe('https://cloud.example/api/voice');
  expect(backend.mock.calls[1][1].headers).toEqual({
    authorization: auth,
    'content-type': 'application/json',
  });
});

it('carries the project and actor through the quote to its team hold', async () => {
  const teamBilling = { user_id: 2, team_id: 'studio', project_id: 'one', project_title: '第一集' };
  const backend = vi.fn(async (url: string, _init: RequestInit) =>
    url.endsWith('/holds/team') ? hold() : Response.json({}),
  );
  const synth = vi.fn(async () => Buffer.from('ID3'));
  const billing = voiceBilling(cloud, backend);
  expect(
    await billing.charge(line, 2, auth, synth, { ...teamBilling, project_id: '' }),
  ).toMatchObject({ status: 400 });
  expect(backend).not.toHaveBeenCalled();
  expect(await billing.charge(line, 2, auth, synth, teamBilling)).toEqual(Buffer.from('ID3'));
  expect(JSON.parse(String(backend.mock.calls[0][1].body))).toMatchObject({
    team_billing: teamBilling,
    amount_fen: 2,
  });
  expect(synth).toHaveBeenCalledTimes(1);
});
