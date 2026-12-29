import http from 'node:http';
import express from 'express';
import { expect, it, onTestFinished, vi } from 'vitest';
import { accountRelay } from './account.ts';
import { createSettings } from './config.ts';
import { voiceBilling } from './voice-billing.ts';
import { teamSession } from './engine/team-session.ts';
import { Engine } from './engine/engine.ts';
import type { Task } from './engine/task.ts';

const billing = { team_id: 'crew', project_id: 'show', project_title: '第一集', user_id: 7 };
const line = { voice: 'multi_male_m191_v3_uranus_bigtts', rate: 0, text: '分'.repeat(28) };
const image = {
  teamBilling: billing,
  account: true,
  provider: 'ark',
  path: '/images/generations',
  method: 'POST',
  body: { model: 'doubao-seedream-5-0-pro-260628', size: '2K', prompt: '海' },
};
it('fails closed on an old relay or account service, with no retry against a personal route', async () => {
  const old = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ error: { message: 'missing' } }, { status: 404 }),
  );
  const desktop = createSettings({ cloudUrl: 'https://cloud.example' });
  const cloud = createSettings({
    accountApi: { url: 'http://accounts', token: 'internal' },
    platformKeys: { ark: 'fake' },
    voicePlatformKey: 'test',
    markup: 1.2,
  });
  const synthesize = vi.fn(async () => Buffer.from('audio'));
  for (const settings of [desktop, cloud]) {
    expect((await accountRelay(image, 'Bearer test', settings, old)).status).toBe(404);
    expect(
      await voiceBilling(settings, old).charge(line, 2, 'Bearer test', synthesize, billing),
    ).toMatchObject({ status: 404 });
  }
  expect(old.mock.calls.map(([url]) => url)).toEqual([
    'https://cloud.example/api/ai/team',
    'https://cloud.example/api/voice/team',
    'http://accounts/holds/team',
    'http://accounts/holds/team',
  ]);
  expect(synthesize).not.toHaveBeenCalled();
});

it('resumes an already submitted video only after matching the cloud session, without a new job', async () => {
  const pending: Task = {
    id: 'existing',
    kind: 'video',
    provider: 'ark',
    baseUrl: 'https://ark.example',
    model: 'test',
    createdAt: 1,
    status: 'running',
    providerJobId: 'submitted',
    teamBilling: billing,
  };
  const execute = vi.fn(async (_task: Task) => ({ status: 'succeeded' as const }));
  const engine = new Engine({
    execute,
    store: {
      load: async () => ({ tasks: [pending], skipped: 0 }),
      put: async () => {},
      remove: async () => {},
    },
  });
  await engine.start();
  const app = express();
  const me = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://cloud.example/api/account/me');
    expect(init.redirect).toBe('error');
    return Response.json({
      id: new Headers(init.headers).get('authorization') === 'Bearer owner' ? 7 : 8,
    });
  });
  app.post('/team-session', express.json(), teamSession(engine, 'https://cloud.example', me));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const post = (token: string) =>
    fetch('http://127.0.0.1:' + (server.address() as { port: number }).port + '/team-session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(billing),
    });
  expect((await post('fo_pat_script')).status).toBe(403);
  expect((await post('other')).status).toBe(403);
  expect(execute).not.toHaveBeenCalled();
  expect((await post('owner')).status).toBe(204);
  expect((await post('owner')).status).toBe(204);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0].providerJobId).toBe('submitted');
});
