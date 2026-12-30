import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Engine } from './engine.ts';
import {
  EngineError,
  readTask,
  type NewTask,
  type Outcome,
  type Task,
  type TaskStore,
} from './task.ts';

const ARK = 'https://ark.cn-beijing.volces.com/api/v3';
const KEY = 'test-only-key';

const tick = () => new Promise(resolve => setImmediate(resolve));
const task = (id: string): NewTask => ({
  id,
  kind: 'image',
  provider: 'ark',
  baseUrl: ARK,
  model: 'model',
  request: { prompt: id },
});

/** An engine over an in-memory store, with an executor the test finishes by hand. */
function setup(initial: Task[] = []) {
  const saved = new Map(initial.map(item => [item.id, item]));
  const store: TaskStore = {
    load: async () => ({ tasks: [...saved.values()], skipped: 0 }),
    put: async item => void saved.set(item.id, structuredClone(item)),
    remove: async id => void saved.delete(id),
  };
  const calls: {
    id: string;
    saved?: string;
    key: string;
    job?: string;
    finish: (outcome: Outcome) => void;
  }[] = [];
  const engine = new Engine({
    store,
    execute: (item, { key }) =>
      new Promise(finish => {
        calls.push({
          id: item.id,
          key,
          saved: saved.get(item.id)?.status,
          job: item.providerJobId,
          finish,
        });
      }),
  });
  const started = () => calls.map(call => call.id);
  return { engine, store, saved, calls, started };
}

test('runs two at a time, oldest first, and starts the next when one finishes', async () => {
  const { engine, calls, started } = setup();
  for (const id of ['a', 'b', 'c']) await engine.add(task(id), KEY);
  await tick();
  assert.deepEqual(started(), ['a', 'b']);

  calls[0].finish({ status: 'succeeded' });
  await tick();
  assert.deepEqual(started(), ['a', 'b', 'c']);
});

test('a task is saved as running before the provider is called', async () => {
  const { engine, calls } = setup();
  await engine.add(task('a'), KEY);
  await tick();
  assert.equal(calls[0].saved, 'running');
});

test('after a restart, a running task is interrupted and never runs again', async () => {
  const { engine, saved, started } = setup([
    { ...task('ran'), status: 'running', createdAt: 1 },
    { ...task('waiting'), context: { caller: 'api' }, status: 'queued', createdAt: 2 },
  ]);
  await engine.start();
  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.equal(saved.get('ran')?.status, 'interrupted');
  assert.deepEqual(started(), ['waiting']);
});

test('after a restart, a task with a saved provider job waits for its key, then polls that job', async () => {
  const { engine, calls } = setup([
    { ...task('video'), kind: 'video', status: 'running', providerJobId: 'job-1', createdAt: 1 },
  ]);
  await engine.start();
  await tick();
  assert.equal(calls.length, 0);
  assert.equal(engine.list()[0].needsKey, true);

  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(
    calls.map(call => [call.id, call.job, call.saved]),
    [['video', 'job-1', 'running']],
  );
});

test('only a queued task can be cancelled, and it never runs', async () => {
  const { engine, calls, started } = setup();
  for (const id of ['a', 'b', 'c']) await engine.add(task(id), KEY);
  await tick();
  await assert.rejects(engine.cancel('a'), EngineError);
  assert.equal((await engine.cancel('c')).status, 'cancelled');

  calls[0].finish({ status: 'succeeded' });
  await tick();
  assert.deepEqual(started(), ['a', 'b']);
});

test('adding the same id twice runs it once', async () => {
  const { engine, started } = setup();
  await engine.add(task('a'), KEY);
  await engine.add(task('a'), KEY);
  await tick();
  assert.deepEqual(started(), ['a']);
});

test('without a key a task waits, and starts when the key arrives', async () => {
  const { engine, started } = setup();
  assert.equal((await engine.add(task('a'))).needsKey, true);
  await tick();
  assert.deepEqual(started(), []);

  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(started(), ['a']);
});

test('a team task can resume only with an account session for that team and actor', async () => {
  const teamBilling = { user_id: 2, team_id: 'studio', project_id: 'one', project_title: '第一集' };
  const { engine, started, saved } = setup([
    { ...task('held'), teamBilling, status: 'queued', createdAt: 1 },
  ]);
  await engine.start();
  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(started(), []);
  await assert.rejects(engine.add({ ...task('wrong'), teamBilling }, KEY), EngineError);
  await engine.add(
    { ...task('other'), teamBilling: { ...teamBilling, user_id: 3 } },
    'frameout-account:other',
  );
  await tick();
  assert.deepEqual(started(), ['other']);
  engine.restoreTeamSession({ ...teamBilling, project_id: 'another' }, 'frameout-account:session');
  await tick();
  assert.deepEqual(started(), ['other']);
  engine.restoreTeamSession(teamBilling, 'frameout-account:session');
  await tick();
  assert.deepEqual(started(), ['other', 'held']);
  assert.equal(JSON.stringify([...saved.values()]).includes('frameout-account:'), false);
});

const PERSONAL = 'frameout-account:original';
const OTHER = 'frameout-account:other';

test('switching sources, accounts or provider keys never changes a queued payment', async () => {
  const { engine, calls, saved } = setup();
  await engine.add(task('busy1'), KEY);
  await engine.add(task('busy2'), KEY);
  await engine.add(task('own'), KEY);
  await engine.add(task('account'), PERSONAL);
  await engine.add(task('second'), OTHER);
  await engine.add(task('account'), 'different-key');
  engine.setKey('ark', ARK, 'updated-provider-key');
  engine.setKey('ark', ARK, OTHER);
  await tick();
  assert.equal(calls.length, 2);
  for (let i = 0; i < 3; ++i) {
    calls[i].finish({ status: 'succeeded' });
    await tick();
  }
  assert.deepEqual(
    calls.slice(2).map(c => [c.id, c.key]),
    [
      ['own', KEY],
      ['account', PERSONAL],
      ['second', OTHER],
    ],
  );
  const disk = JSON.stringify([...saved.values()]);
  assert.equal(disk.includes('keyTag'), false);
  for (const key of [PERSONAL, OTHER, KEY]) assert.equal(disk.includes(key), false);
});

test('after restart queued desktop tasks wait for their original keys without exposing them', async () => {
  const first = setup();
  for (const id of ['busy1', 'busy2', 'own']) await first.engine.add(task(id), KEY);
  const events: unknown[] = [];
  first.engine.subscribe(event => events.push(event));
  const pendingAccount = await first.engine.add(task('personal'), PERSONAL);
  assert.equal(pendingAccount.paymentSource, 'account');
  assert.equal('keyTag' in pendingAccount, false);
  assert.equal(JSON.stringify(events).includes('keyTag'), false);
  await tick();
  const disk = JSON.stringify([...first.saved.values()]);
  assert.equal(disk.includes(PERSONAL), false);
  assert.equal(disk.includes(KEY), false);
  const restored = (JSON.parse(disk) as unknown[]).map(value => {
    const task = readTask(value);
    assert.ok(task);
    return task;
  });
  const { engine, started, calls } = setup(restored);
  await engine.start();
  engine.setKey('ark', ARK, OTHER);
  engine.setKey('ark', ARK, 'another-key');
  await tick();
  assert.deepEqual(started(), []);
  const pending = engine.list().filter(item => item.needsKey);
  assert.deepEqual(
    pending.map(item => item.paymentSource),
    ['own', 'account'],
  );
  assert.equal(JSON.stringify(pending).includes('keyTag'), false);
  engine.setKey('ark', ARK, PERSONAL);
  await tick();
  assert.deepEqual(started(), ['personal']);
  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(
    calls.map(c => [c.id, c.key]),
    [
      ['personal', PERSONAL],
      ['own', KEY],
    ],
  );
});

test('a refreshed account can poll an existing video, but cannot supply an own-key job', async () => {
  const { engine, calls } = setup([
    {
      ...task('personal'),
      paymentSource: 'account',
      kind: 'video',
      status: 'running',
      providerJobId: 'job-a',
      createdAt: 1,
    },
    {
      ...task('own'),
      paymentSource: 'own',
      kind: 'video',
      status: 'running',
      providerJobId: 'job-b',
      createdAt: 2,
    },
  ]);
  await engine.start();
  engine.setKey('ark', ARK, 'frameout-account:refreshed');
  await tick();
  assert.deepEqual(
    calls.map(c => c.job),
    ['job-a'],
  );
  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(
    calls.map(c => c.job),
    ['job-a', 'job-b'],
  );
});

test('legacy desktop submissions without a known payer do not start on a new key', async () => {
  const { engine, saved, started } = setup([
    {
      ...task('legacy'),
      context: { cardId: 'card', projectId: 'project' },
      status: 'queued',
      createdAt: 1,
    },
  ]);
  await engine.start();
  engine.setKey('ark', ARK, PERSONAL);
  engine.setKey('ark', ARK, KEY);
  await tick();
  assert.deepEqual(started(), []);
  assert.equal(saved.get('legacy')?.status, 'interrupted');
  assert.match(saved.get('legacy')?.error?.message ?? '', /付款来源/);
});

test('simultaneous submissions of one id cannot replace the first saved payer', async () => {
  const { engine, saved, calls } = setup();
  for (const id of ['busy1', 'busy2']) await engine.add(task(id), KEY);
  const results = await Promise.all([
    engine.add(task('same'), PERSONAL),
    engine.add(task('same'), KEY),
  ]);
  assert.deepEqual(
    results.map(task => task.paymentSource),
    ['account', 'account'],
  );
  assert.equal(saved.get('same')?.paymentSource, 'account');
  await tick();
  calls[0].finish({ status: 'succeeded' });
  await tick();
  assert.deepEqual(
    calls.filter(c => c.id === 'same').map(c => c.key),
    [PERSONAL],
  );
});

test('a desktop sign-in cannot start or replace platform-key jobs', async () => {
  const { engine, calls } = setup();
  await engine.add({ ...task('api'), context: { caller: 'studio' } });
  engine.setKey('ark', ARK, PERSONAL);
  await tick();
  assert.equal(calls.length, 0);
  engine.setKey('ark', ARK, KEY);
  engine.setKey('ark', ARK, OTHER);
  await engine.add({ ...task('api2'), context: { caller: 'studio' } });
  await tick();
  assert.deepEqual(
    calls.map(c => c.key),
    [KEY, KEY],
  );
});

test('a failed acknowledgement keeps the task, suppresses removal and prevents resubmission', async () => {
  const { engine, store, saved, started } = setup([
    { ...task('done'), status: 'succeeded', createdAt: 1 },
  ]);
  await engine.start();
  const removed: string[] = [];
  engine.subscribe(event => {
    if (event.type === 'removed') removed.push(event.id);
  });
  const remove = store.remove;
  store.remove = async () => {
    throw new Error('disk unavailable');
  };
  await assert.rejects(engine.acknowledge('done'), /disk unavailable/);
  assert.deepEqual(removed, []);
  assert.equal((await engine.add(task('done'), KEY)).status, 'succeeded');
  assert.deepEqual(started(), []);
  store.remove = remove;
  await engine.acknowledge('done');
  assert.deepEqual(removed, ['done']);
  assert.equal(saved.size, 0);
  assert.deepEqual(engine.list(), []);
});
