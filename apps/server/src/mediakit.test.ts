import http from 'node:http';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { MEDIAKIT_KEY_HEADER } from './mediakit.ts';

it('forwards the editor to AI MediaKit with the user’s key, only on its own paths', async () => {
  const upstream = vi.fn().mockResolvedValue(Response.json({ data: { project_id: 'proj_1' } }));
  const server = http.createServer(createApp(createSettings(), { fetch: upstream }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/amk-proxy`;
  const post = (path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ name: '第 1 集' }),
    });
  try {
    expect((await post('/api/v1/editing/projects')).status).toBe(401);
    expect((await post('/api/v1/billing/recharge', { [MEDIAKIT_KEY_HEADER]: 'k' })).status).toBe(
      403,
    );
    const ok = await post('/api/v1/editing/projects?x=1', { [MEDIAKIT_KEY_HEADER]: 'amk-key' });
    expect(await ok.json()).toEqual({ data: { project_id: 'proj_1' } });
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe('https://mediakit.cn-beijing.volces.com/api/v1/editing/projects?x=1');
    expect(init.headers.Authorization).toBe('Bearer amk-key');
    expect(JSON.parse(Buffer.from(init.body).toString())).toEqual({ name: '第 1 集' });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
