import http from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import type { FetchImpl } from './relay.ts';
import { VOICE_KEY_HEADER, VOICE_PATH } from './voice.ts';

async function serve(app: http.RequestListener) {
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

async function recording(fetchImpl: FetchImpl) {
  const base = await serve(createApp(createSettings(), { fetch: fetchImpl, objectStore: null }));
  return (signal?: AbortSignal) =>
    fetch(base + VOICE_PATH + '/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'audio/wav', [VOICE_KEY_HEADER]: 'mock-only' },
      body: new Uint8Array(100),
      signal,
    });
}

const success = { 'x-api-status-code': '20000000' };

it.each(['headers', 'body'])(
  'closes the provider connection during %s on disconnect',
  async stage => {
    const opened = vi.fn();
    const closed = vi.fn();
    const provider = await serve((req, res) => {
      req.resume();
      opened();
      res.once('close', closed);
      if (stage === 'body') {
        res.writeHead(200, success);
        res.write('{"result":');
      }
    });
    let reply: Response | undefined;
    const upstream = vi.fn<FetchImpl>(async (_, init) => {
      reply = await fetch(provider, init);
      return reply;
    });
    const post = await recording(upstream);
    const client = new AbortController();
    const request = post(client.signal);
    await vi.waitFor(() => {
      expect(opened).toHaveBeenCalledOnce();
      if (stage === 'body') expect(reply?.bodyUsed).toBe(true);
    });
    client.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(upstream.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(upstream).toHaveBeenCalledOnce();
  },
);

it('still times out once at 180 seconds and reports the failure to a connected client', async () => {
  const timeout = new AbortController();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  onTestFinished(() => {
    timer.mockRestore();
  });
  const upstream = vi.fn<FetchImpl>(async (_, { signal }) => {
    timeout.abort();
    signal?.throwIfAborted();
    return Response.json({ result: { utterances: [] } }, { headers: success });
  });
  const post = await recording(upstream);
  const response = await post();
  expect(timer).toHaveBeenCalledWith(180_000);
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: { code: 'VOICE_UNREACHABLE' } });
  expect(upstream).toHaveBeenCalledOnce();
});

it('keeps credentials and recording details from both provider error headers private', async () => {
  const upstream = vi
    .fn<FetchImpl>()
    .mockResolvedValueOnce(
      new Response('{}', {
        headers: {
          'x-api-message': 'mock-only: private recording',
          'x-api-status-code': '45000001',
        },
      }),
    )
    .mockResolvedValueOnce(new Response('{}', { headers: { 'x-api-status-code': 'mock-only' } }))
    .mockResolvedValueOnce(
      new Response('', { status: 403, headers: { 'x-api-message': 'mock-only' } }),
    );
  const post = await recording(upstream);
  for (const status of [502, 502, 401]) {
    const response = await post();
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(body).not.toMatch(/mock-only|private recording|45000001/);
    expect(JSON.parse(body).error.code).toBe(status === 401 ? 'VOICE_KEY_REFUSED' : 'VOICE_FAILED');
  }
  expect(upstream).toHaveBeenCalledTimes(3);
});

it.each([
  '{"result":',
  '{}',
  '{"result":{"utterances":{}}}',
  '{"result":{"utterances":[null]}}',
  '{"result":{"utterances":[{"text":"private","start_time":0,"end_time":0}]}}',
  '{"result":{"text":"private","utterances":[]}}',
])('rejects a damaged success response %s instead of reporting silence', async body => {
  const upstream = vi.fn<FetchImpl>().mockResolvedValue(new Response(body, { headers: success }));
  const post = await recording(upstream);
  const response = await post();
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: { code: 'VOICE_FAILED' } });
  expect(upstream).toHaveBeenCalledOnce();
});

it('preserves explicit silence and empty results without aborting completed calls', async () => {
  const upstream = vi
    .fn<FetchImpl>()
    .mockResolvedValueOnce(new Response(null, { headers: { 'x-api-status-code': '20000003' } }))
    .mockResolvedValueOnce(
      new Response('{}', { status: 400, headers: { 'x-api-status-code': '45000002' } }),
    )
    .mockResolvedValueOnce(Response.json({ result: { utterances: [] } }, { headers: success }));
  const post = await recording(upstream);
  for (let i = 0; i < 3; i++) {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ lines: [] });
    expect(upstream.mock.calls[i][1].signal?.aborted).toBe(false);
  }
  expect(upstream).toHaveBeenCalledTimes(3);
});
