import { PROVIDERS } from '@frameout/shared';
import { expect, it, vi } from 'vitest';
import { login, resetAccountForTests } from '../../shell/settings/account';
import { restorePaidJobs } from './restore-paid-jobs';

it('hands back a matching session when the task snapshot arrives before sign-in', async () => {
  const teamBilling = { user_id: 7, team_id: 'team', project_id: 'one', project_title: '第一集' };
  const job = {
    id: 'task1',
    kind: 'video' as const,
    status: 'running' as const,
    needsKey: true,
    teamBilling,
    context: { projectId: 'one', cardId: 'card', label: '镜头' },
  };
  const request = vi.fn(async (path: string, _init: RequestInit) =>
    path.endsWith('/login')
      ? Response.json({ token: 'session', account: { id: 7, email: 'user@x.co', balance_fen: 20 } })
      : new Response(null, { status: 204 }),
  );
  vi.stubGlobal('fetch', request);
  const stop = restorePaidJobs(
    'one',
    () => {},
    listener => {
      listener({
        type: 'snapshot',
        tasks: [
          job,
          { ...job, id: 'task2' },
          { ...job, teamBilling: { ...teamBilling, user_id: 5 } },
        ],
      });
      return () => {};
    },
  );
  try {
    expect(request).not.toHaveBeenCalled();
    await login('user@x.co', 'password', false);
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/account/login',
      '/api/tasks/team-session',
    ]);
    expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual(teamBilling);
  } finally {
    stop();
    resetAccountForTests();
    vi.unstubAllGlobals();
  }
});

it('keeps the team-only path even if the local desktop service is too old', async () => {
  const { addImageTask, addVideoTask } = await import('./engine-tasks');
  const old = vi.fn(async (_path: string) =>
    Response.json({ error: { message: 'No team support' } }, { status: 404 }),
  );
  vi.stubGlobal('fetch', old);
  const common = {
    id: 'shot',
    provider: 'ark' as const,
    baseUrl: 'https://ark.example',
    model: 'test',
    apiKey: 'frameout-account:test',
    teamBilling: { team_id: 'team', project_id: 'project', project_title: '第一集', user_id: 5 },
    context: { projectId: 'project', cardId: 'shot', label: '镜头' },
  };
  try {
    await expect(
      addImageTask({ ...common, request: { prompt: 'moon', size: '1K', references: [] } }),
    ).rejects.toThrow();
    await expect(
      addVideoTask({
        ...common,
        request: { prompt: 'moon', ratio: '16:9', resolution: '720p', duration: 5 },
      }),
    ).rejects.toThrow();
    expect(old.mock.calls.map(([path]) => path)).toEqual(['/api/tasks/team', '/api/tasks/team']);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('restores personal sessions only for a matching account task at an official address', async () => {
  const job = {
    id: 'task1',
    kind: 'video' as const,
    status: 'running' as const,
    needsKey: true,
    provider: 'ark' as const,
    baseUrl: PROVIDERS.ark.baseUrl,
    paymentSource: 'account' as const,
    context: { projectId: 'one', cardId: 'card', label: '镜头' },
  };
  const request = vi.fn(async (path: string, _init: RequestInit) =>
    path.endsWith('/login')
      ? Response.json({ token: 'session', account: { id: 7, email: 'user@x.co', balance_fen: 20 } })
      : new Response(null, { status: 204 }),
  );
  vi.stubGlobal('fetch', request);
  await login('user@x.co', 'password', false);
  const stop = restorePaidJobs(
    'one',
    () => {},
    listener => {
      listener({
        type: 'snapshot',
        tasks: [
          { ...job, paymentSource: 'own' },
          { ...job, paymentSource: undefined },
          { ...job, baseUrl: 'https://other.example' },
          { ...job, needsKey: false },
          { ...job, context: { ...job.context, projectId: 'two' } },
        ],
      });
      expect(request).toHaveBeenCalledTimes(1);
      listener({ type: 'snapshot', tasks: [job, { ...job, id: 'task2' }] });
      return () => {};
    },
  );
  try {
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/account/login',
      '/api/tasks/keys',
    ]);
    expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual({
      provider: 'ark',
      baseUrl: PROVIDERS.ark.baseUrl,
      apiKey: 'frameout-account:session',
    });
  } finally {
    stop();
    resetAccountForTests();
    vi.unstubAllGlobals();
  }
});
