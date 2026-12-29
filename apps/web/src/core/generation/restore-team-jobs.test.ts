import { expect, it, vi } from 'vitest';
import { login, resetAccountForTests } from '../../shell/settings/account';
import { restoreTeamJobs } from './restore-team-jobs';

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
  const stop = restoreTeamJobs(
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
