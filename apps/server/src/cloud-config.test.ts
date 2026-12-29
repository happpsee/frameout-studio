import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import http from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { settingsFromEnv, createSettings } from './config.ts';

it('validates remote account origins while retaining local development', () => {
  const origin = (value: string) => settingsFromEnv({ FRAMEOUT_CLOUD_URL: value }).cloudUrl;
  expect(origin('https://Accounts.example:8443/')).toBe('https://accounts.example:8443');
  expect(origin('http://127.0.0.1:8100/')).toBe('http://127.0.0.1:8100');
  expect(origin('http://[::1]:8100')).toBe('http://[::1]:8100');
  expect(origin('')).toBeNull();
  for (const value of [
    'http://example.test',
    'https://user:pass@example.test',
    'https://example.test/api',
    'https://example.test?token=secret',
    'https://example.test/#',
    'ftp://127.0.0.1',
    'https://host\\path',
  ]) {
    expect(() => origin(value)).toThrow(/FRAMEOUT_CLOUD_URL/);
  }
});

it('checks the authenticated account backend and returns a generic failure when offline', async () => {
  const accountApi = { url: 'http://api:8001', token: 'internal' };
  const backend = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: 'ok' }))
    .mockResolvedValueOnce(new Response('private details', { status: 403 }))
    .mockRejectedValueOnce(new Error('private details'));
  const server = http.createServer(createApp(createSettings({ accountApi }), { fetch: backend }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const probe = await fetch(origin + '/api/ready');
  expect(probe.status).toBe(200);
  expect(probe.headers.get('cache-control')).toBe('no-store');
  expect(backend).toHaveBeenCalledWith(
    'http://api:8001/ready',
    expect.objectContaining({ headers: { 'x-internal-token': 'internal' }, redirect: 'error' }),
  );
  for (let i = 0; i < 2; i++) {
    const result = await fetch(origin + '/api/ready');
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ status: 'unavailable' });
  }
  expect((await fetch(origin + '/api/health')).status).toBe(200);
});

it('runs the image probe against readiness, with liveness only in standalone mode', async () => {
  let status = 200;
  let body = '{"status":"ok"}';
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url!);
    if (req.url === '/api/health') return res.end('{"status":"ok"}');
    res.writeHead(status, { location: '/api/health' }).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as { port: number }).port;
  async function probe(url = 'http://api:8001') {
    const script = path.resolve(import.meta.dirname, '../scripts/healthcheck.mjs');
    const child = spawn(process.execPath, [script], {
      env: { PORT: String(port), FRAMEOUT_ACCOUNT_API_URL: url },
    });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    const [code] = await once(child, 'close');
    expect(output).toBe('');
    return code;
  }
  expect(await probe()).toBe(0);
  for (status of [503, 302]) expect(await probe()).toBe(1);
  status = 200;
  for (body of ['{"status":"unavailable"}', 'private error']) expect(await probe()).toBe(1);
  expect(await probe('')).toBe(0);
  expect(requests).toEqual([...Array(5).fill('/api/ready'), '/api/health']);
}, 15000);
