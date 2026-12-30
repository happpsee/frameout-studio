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
    if (url === 'http://api.internal/holds' || url === 'http://api.internal/holds/team')
      return Response.json({ hold_id: 7, balance_fen: 0 });
    if (url === 'http://api.internal/me') return Response.json({ id: 1 });
    if (url.startsWith('http://api.internal/')) return Response.json({ closed: true });
    if (url === ark + '/contents/generations/tasks') return Response.json({ id: 'cgt-1' });
    if (url.endsWith('/tasks/ok')) return Response.json({ id: 'ok', status: 'succeeded' });
    if (url.endsWith('/tasks/bad')) return Response.json({ id: 'bad', status: 'failed' });
    if (url.endsWith('/tasks/gone')) throw new Error('network');
    if (url.endsWith('/tasks/run')) return Response.json({ id: 'run', status: 'running' });
    throw new Error(`unexpected ${url}`);
  });
}
const sent = (fetch: { mock: { calls: [string, RequestInit][] } }) =>
  fetch.mock.calls
    .filter(([url]) => url.startsWith('http://api.internal/') && !url.includes('/me'))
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
  const stale = [
    { hold_id: 1, task: 'ark:ok' },
    { hold_id: 2, task: 'ark:run' },
    { hold_id: 3, task: 'ark:gone' },
    { hold_id: 4, task: null },
  ];
  const ask = world();
  const fetch = vi.fn(async (url: string, init: RequestInit) =>
    url.includes('/holds/stale')
      ? Response.json(url.endsWith('after=0') ? stale : [])
      : ask(url, init),
  );
  await sweepHolds(cloud, fetch, (method, path, o) =>
    fetch('http://api.internal' + path, {
      method,
      body: o?.body === undefined ? undefined : JSON.stringify(o.body),
    }),
  );
  // Ark could not be reached about `gone`: the sweep goes on and asks again next time.
  expect(sent(fetch).slice(1)).toEqual([
    '/tasks/finish?task=ark%3Aok {"ok":true}',
    '/holds/4/void ',
    '/holds/stale?minutes=30&after=4 ',
  ]);
});

it('settles a video at once when its hold cannot wait, and keeps others from a task', async () => {
  const fetch = world();
  const lost = vi.fn(async (url: string, init: RequestInit) =>
    url.endsWith('/holds/7/task') ? Response.json({}, { status: 500 }) : fetch(url, init),
  );
  await accountRelay(video, 'Bearer t', cloud, lost);
  expect(lost.mock.calls.at(-1)?.[0]).toBe('http://api.internal/holds/7/settle');

  const stranger = vi.fn(async (url: string, init: RequestInit) =>
    url.includes('/me/tasks')
      ? Response.json({ error: { code: 'NO_TASK', message: '没有这个任务' } }, { status: 404 })
      : fetch(url, init),
  );
  expect((await accountRelay(query('ok'), 'Bearer other', cloud, stranger)).status).toBe(404);
  expect(stranger.mock.calls.some(([url]) => url.startsWith(ark))).toBe(false);
});

it('a 可灵 video paid from the account is priced, waits for its task, and is charged when made', async () => {
  const kling = OFFICIAL_BASE_URLS.kling;
  const settings = createSettings({
    accountApi: { url: 'http://api.internal', token: 'internal' },
    platformKeys: { kling: 'platform-kling-key' },
    markup: 1.2,
  });
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === 'http://api.internal/holds') return Response.json({ hold_id: 9, balance_fen: 0 });
    if (url.startsWith('http://api.internal/')) return Response.json({ closed: true });
    if (url === kling + '/image-to-video/kling-2.6')
      return Response.json({ code: 0, data: { id: '8936', status: 'submitted' } });
    if (url === kling + '/tasks?task_ids=8936')
      return Response.json({ code: 0, data: [{ id: '8936', status: 'succeeded', outputs: [] }] });
    throw new Error(`unexpected ${url}`);
  });
  await accountRelay(
    {
      account: true,
      provider: 'kling',
      path: '/image-to-video/kling-2.6',
      method: 'POST',
      body: { contents: [], settings: { resolution: '720p', duration: 5 } },
    },
    'Bearer t',
    settings,
    fetch,
  );
  await accountRelay(
    { account: true, provider: 'kling', path: '/tasks?task_ids=8936', method: 'GET' },
    'Bearer t',
    settings,
    fetch,
  );
  expect(sent(fetch)).toEqual([
    // 5 s at ¥0.3, and 20% more: 180 fen.
    '/holds {"amount_fen":180,"detail":"生成视频"}',
    '/holds/9/task {"task":"kling:8936"}',
    '/tasks/finish?task=kling%3A8936 {"ok":true}',
  ]);
});

it.each([{ error: { message: 'refused' } }, { status: 'failed' }])(
  'releases a rejected team submission even on HTTP 200: %j',
  async answer => {
    const fallback = world();
    const fetch = vi.fn(async (url: string, init: RequestInit) =>
      url === ark + video.path ? Response.json(answer) : fallback(url, init),
    );
    const teamBilling = { team_id: 't', user_id: 1, project_id: 'p', project_title: '第一集' };
    await accountRelay({ ...video, teamBilling }, 'Bearer t', cloud, fetch);
    expect(sent(fetch).slice(1)).toEqual(['/holds/7/void ']);
  },
);

it('a changed account rate never blocks polling an existing video', async () => {
  const fetch = world();
  const result = await accountRelay(
    { ...query('ok'), quotedMarkup: 1.5 },
    'Bearer t',
    cloud,
    fetch,
  );
  expect(result.status).toBe(200);
});
