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

it('withholds an unusable voice rate locally and when forwarding a cloud quote', async () => {
  const markup = Number.MAX_VALUE;
  const upstream = vi.fn();
  const synth = vi.fn();
  const billing = voiceBilling({ ...cloud, markup }, upstream);
  expect(await billing.price()).toEqual({ markup: null });
  expect(await billing.charge(line, 1, auth, synth)).toMatchObject({ status: 503 });
  expect(upstream).not.toHaveBeenCalled();
  expect(synth).not.toHaveBeenCalled();

  const remote = vi.fn().mockResolvedValueOnce(Response.json({ markup }));
  const desktop = voiceBilling(createSettings({ cloudUrl: 'https://cloud.example' }), remote);
  expect(await desktop.price()).toEqual({ markup: null });
});

it('rejects a stale voice quote before any hold and charges the exact corrected amount once', async () => {
  const backend = vi.fn().mockResolvedValueOnce(hold()).mockResolvedValueOnce(Response.json({}));
  const synth = vi.fn(async () => Buffer.from('ok'));
  const billing = voiceBilling({ ...cloud, markup: 2.24 }, backend);
  const phrase = { ...line, text: '字'.repeat(312) + 'a' };
  expect(await billing.charge(phrase, 22, auth, synth)).toMatchObject({ status: 409 });
  expect(backend).not.toHaveBeenCalled();
  expect(await billing.charge(phrase, 21, auth, synth)).toEqual(Buffer.from('ok'));
  expect(JSON.parse(backend.mock.calls[0][1].body).amount_fen).toBe(21);
  expect(backend).toHaveBeenCalledTimes(2);
  expect(synth).toHaveBeenCalledOnce();
});

it('checks the longest allowed line when deciding whether a rate can be published', async () => {
  const largest = Math.floor(Number.MAX_SAFE_INTEGER / 18);
  const price = (markup: number) => voiceBilling({ ...cloud, markup }, vi.fn()).price();
  expect(await price(largest)).toEqual({ markup: largest });
  expect(await price(largest + 1)).toEqual({ markup: null });
});
