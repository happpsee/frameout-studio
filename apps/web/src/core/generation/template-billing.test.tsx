import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY_PREFIX, createClient } from '@frameout/shared';
import { login, resetAccountForTests, saveWanKey, setSource } from '../../shell/settings/account';
import { defaults } from '../../shell/settings/preferences';
import type { Card } from '../../types';
import { initialState, serializeProject } from '../project/project';
import { useWorkspace } from '../project/useWorkspace';
import { useGeneration } from './useGeneration';
import { useWorkflow } from './useWorkflow';
import { captureTemplate, templatePrice } from './workflow-templates';
import { createWorkflow } from './workflow';
import { approveConnections } from './template-billing';
import { inspectBatch } from './batch-check';
import { projectCost } from './pricing';

vi.mock('@frameout/shared', async original => ({
  ...(await original<typeof import('@frameout/shared')>()),
  createClient: vi.fn(),
}));
const ark = { ...defaults('ark'), key: 'test-ark-only' };
const wan = { ...defaults('dashscope'), key: 'test-wan-only', duration: 5 };
const submitVideo = vi.fn();
const getVideo = vi.fn();
const complete = { id: 'job-1', status: 'succeeded', src: 'https://media.example/cut.mp4' };
const frame: Card = {
  id: 'actor',
  kind: 'image',
  name: '张',
  src: 'https://media.example/frame.png',
  x: 0,
  y: 0,
};
function capture(providers: (typeof ark)[], fromText = false) {
  const videos = providers.map((profile, i): Card => ({
    id: 'take-' + i,
    kind: 'video',
    name: profile.provider,
    x: 0,
    y: 450,
    src: 'https://media.example/old.mp4',
    sourceId: fromText ? '' : frame.id,
    provider: profile.provider,
    job: {
      id: 'old',
      status: 'succeeded',
      config: profile,
      prompt: '向前走',
      provider: profile.provider,
    },
  }));
  return captureTemplate(
    '原模型',
    { ...initialState(), cards: [frame, ...videos] },
    videos.map(c => c.id),
    ark,
  );
}
function setup(providers: (typeof ark)[], fromText = false, main = ark) {
  const template = capture(providers, fromText);
  const hook = renderHook(() => {
    const workspace = useWorkspace('test-templates');
    const generation = useGeneration({
      getProject: () => workspace.projectRef.current,
      update: workspace.update,
      toast: vi.fn(),
    });
    const workflow = useWorkflow({ ...workspace, generation, toast: vi.fn(), enabled: true });
    return { workflow, generation, workspace };
  });
  act(() => {
    hook.result.current.generation.setConfig(main);
    hook.result.current.workspace.update(d => {
      d.cards.push(frame);
    });
  });
  act(() =>
    hook.result.current.workflow.prepareTemplate(
      template,
      fromText ? {} : { [template.slots[0].id]: frame.id },
      {},
    ),
  );
  const project = () => hook.result.current.workspace.project;
  const run = () => project().workflow!;
  const start = () => act(async () => hook.result.current.workflow.start());
  return { hook, project, run, start };
}
beforeEach(async () => {
  localStorage.clear();
  vi.mocked(createClient)
    .mockClear()
    .mockReturnValue({ submitVideo, getVideo } as never);
  submitVideo.mockReset().mockResolvedValue(complete);
  getVideo.mockReset().mockResolvedValue(complete);
  await saveWanKey(wan.key, false);
});
afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('replays a comparison using its saved providers, prices and keys despite a different global video choice', async () => {
  setSource('video', 'wan');
  const { run, project, start } = setup([ark, wan]);
  expect(templatePrice(run().steps)).toBe('约 ¥9.05');
  expect(inspectBatch(run(), project()).known).toBe(9.05);
  await start();
  await waitFor(() => expect(run().status).toBe('completed'));
  expect(vi.mocked(createClient).mock.calls.map(([c]) => [c?.provider, c?.key])).toEqual([
    ['ark', ark.key],
    ['dashscope', wan.key],
  ]);
  expect(submitVideo).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(serializeProject(project()))).not.toContain('test-wan-only');
});

it('enforces the text-to-video price when Wan switches models without a first frame', async () => {
  setSource('video', 'wan');
  const { run, project, start, hook } = setup([wan], true);
  expect(templatePrice(run().steps)).toBe('约 ¥3.00');
  expect(inspectBatch(run(), project()).known).toBe(3);
  act(() => hook.result.current.workflow.setBudget(2));
  await start();
  expect(createClient).not.toHaveBeenCalled();
  expect(run().checkpointId).toBeUndefined();
  act(() => hook.result.current.workflow.setBudget(3));
  await start();
  await waitFor(() => expect(run().status).toBe('completed'));
  expect(projectCost(project().cards)).toBe(3);
  expect(project().cards.at(-1)?.job?.config.videoModel).toBe('wan2.6-t2v');
});

it('does not borrow the main key for missing credentials or an untrusted service URL', async () => {
  const { start } = setup([{ ...wan, baseUrl: 'https://wrong.example/path' }]);
  await start();
  expect(createClient).not.toHaveBeenCalled();
  cleanup();
  localStorage.clear();
  await saveWanKey('', false);
  await setup([wan]).start();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses only the selected payment source and keeps the saved service with account billing', async () => {
  setSource('video', 'account');
  const { start, project, run } = setup([wan], false, { ...ark, key: '' });
  await start();
  expect(createClient).not.toHaveBeenCalled();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'test-token',
        account: { email: 'test@example.com', balance_fen: 5000 },
      }),
    ),
  );
  await login('test@example.com', 'test-only', false);
  await start();
  await waitFor(() => expect(run().status).toBe('completed'));
  expect(createClient).toHaveBeenCalledWith(
    expect.objectContaining({ provider: 'dashscope', key: ACCOUNT_KEY_PREFIX + 'test-token' }),
  );
  expect(JSON.stringify(serializeProject(project()))).not.toContain('test-token');
});

it('pauses before a subsequent submission if the credential changed during a paid batch', async () => {
  const { start, run } = setup([ark, wan]);
  submitVideo.mockImplementationOnce(async () => {
    await saveWanKey('changed', false);
    return complete;
  });
  await start();
  await waitFor(() => expect(run().status).toBe('paused'));
  expect(submitVideo).toHaveBeenCalledTimes(1);
  expect(run().steps[1].status).toBe('queued');
});

it('resumes a known job with the saved provider without starting another paid request', async () => {
  submitVideo.mockResolvedValueOnce({ id: 'job-1', status: 'queued' });
  const { start, run, project, hook } = setup([wan]);
  await start();
  await waitFor(() => expect(project().cards[1]?.job?.id).toBe('job-1'));
  act(() => hook.result.current.generation.stop());
  await waitFor(() => expect(run().status).toBe('paused'));
  await start();
  await waitFor(() => expect(run().status).toBe('completed'));
  expect(submitVideo).toHaveBeenCalledTimes(1);
  expect(getVideo).toHaveBeenCalledOnce();
  expect(vi.mocked(createClient).mock.calls[1][0]?.key).toBe(wan.key);
});

it('uses the current project wallet for approved steps and pauses on a payer change', async () => {
  setSource('video', 'account');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'account-only',
        account: { id: 2, email: 'viewer@example.test', balance_fen: 200 },
      }),
    ),
  );
  await login('viewer@example.test', 'test-only', false);
  const { run } = setup([ark, wan]);
  const wallet = { team_id: 'team1', user_id: 2, project_id: 'p1', project_title: 'one' };
  const config = { ...ark, teamBilling: wallet };
  const approved = approveConnections(run(), config);
  for (const step of run().steps) {
    expect(approved(step, config)?.teamBilling).toEqual(wallet);
    expect(approved(step, ark)).toBeUndefined();
    expect(
      approved(step, { ...config, teamBilling: { ...wallet, team_id: 'team2' } }),
    ).toBeUndefined();
    expect(approved(step, { ...config, teamBilling: { ...wallet, user_id: 3 } })).toBeUndefined();
  }
  expect(JSON.stringify(run())).not.toContain('teamBilling');
});

it('does not switch payment source on an ordinary shot plan after confirmation', async () => {
  setSource('image', 'account');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'member-only',
        account: { id: 2, email: 'viewer@example.test', balance_fen: 200 },
      }),
    ),
  );
  await login('viewer@example.test', 'test-only', false);
  const run = createWorkflow('远山', false, ark);
  const config = {
    ...ark,
    teamBilling: { team_id: 'team1', user_id: 2, project_id: 'p1', project_title: 'one' },
  };
  const approve = approveConnections(run, config);
  expect(approve(run.steps[0], config)).toBeDefined();
  setSource('image', 'own');
  expect(approve(run.steps[0], config)).toBeUndefined();
});
