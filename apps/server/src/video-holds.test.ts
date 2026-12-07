import { expect, it, vi } from 'vitest';
import { OFFICIAL_BASE_URLS } from '@frameout/shared';
import { accountRelay } from './account.ts';
import { createSettings } from './config.ts';
import { sweepHolds } from './video-holds.ts';

const ark = OFFICIAL_BASE_URLS.ark;
const cloud = createSettings({
  accountApi: { url: 'http://api.internal', token: 'internal' },
  platformKeys: { ark: 'platform-ark-key' },
});
const video = {
  account: true,
  provider: 'ark',
  path: '/contents/generations/tasks',
  method: 'POST',
  body: { model: 'doubao-seedance-2-5-260628', resolution: '720p', duration: 5, content: [] },
};
const query = (id: string) => ({
  account: true,
  provider: 'ark',
  path: `/contents/generations/tasks/${id}`,
  method: 'GET',
});

/** The account backend and Ark: task `ok` was made, `bad` was refused. */
function world() {
  return vi.fn(async (url: string, _init: RequestInit) => {
    if (url === 'http://api.internal/holds') return Response.json({ hold_id: 7, balance_fen: 0 });
    if (url === 'http://api.internal/me') return Response.json({ id: 1 });
    if (url.startsWith('http://api.internal/')) return Response.json({ closed: true });
    if (url === ark + '/contents/generations/tasks') return Response.json({ id: 'cgt-1' });
    if (url.endsWith('/tasks/ok')) return Response.json({ id: 'ok', status: 'succeeded' });
    if (url.endsWith('/tasks/bad')) return Response.json({ id: 'bad', status: 'failed' });
    if (url.endsWith('/tasks/run')) return Response.json({ id: 'run', status: 'running' });
    throw new Error(`unexpected ${url}`);
  });
}
const sent = (fetch: ReturnType<typeof world>) =>
  fetch.mock.calls
    .filter(([url]) => url.startsWith('http://api.internal/') && !url.endsWith('/me'))
    .map(([url, init]) => `${url.slice(19)} ${String(init.body ?? '')}`);

it('charges a video when it is made and gives the money back when it fails', async () => {
  const fetch = world();
  await accountRelay(video, 'Bearer t', cloud, fetch);
  await accountRelay(query('ok'), 'Bearer t', cloud, fetch);
  await accountRelay(query('bad'), 'Bearer t', cloud, fetch);
  await accountRelay(query('run'), 'Bearer t', cloud, fetch);
  expect(sent(fetch).slice(1)).toEqual([
    // Submitted: the hold waits for the task instead of being settled.
    '/holds/7/task {"task":"ark:cgt-1"}',
    '/tasks/finish?task=ark%3Aok {"ok":true}',
    '/tasks/finish?task=ark%3Abad {"ok":false}',
  ]);
});

it('sweeps holds nobody came back for: asks Ark about tasks, gives back lost settlements', async () => {
  const fetch = world();
  fetch.mockImplementationOnce(async () =>
    Response.json([
      { hold_id: 1, task: 'ark:ok' },
      { hold_id: 2, task: 'ark:run' },
      { hold_id: 3, task: null },
    ]),
  );
  await sweepHolds(cloud, fetch, (method, path, o) =>
    fetch('http://api.internal' + path, {
      method,
      body: o?.body === undefined ? undefined : JSON.stringify(o.body),
    }),
  );
  expect(sent(fetch).slice(1)).toEqual([
    '/tasks/finish?task=ark%3Aok {"ok":true}',
    '/holds/3/void ',
  ]);
});
