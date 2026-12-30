// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../project/useWorkspace';
import { useGeneration } from './useGeneration';
import { useWorkflow } from './useWorkflow';
import { createClient } from '@frameout/shared';
import * as consistency from './consistency';
import { quote } from './pricing';
import { defaults } from '../../shell/settings/preferences';
import { login, resetAccountForTests, setSource } from '../../shell/settings/account';
import { getMedia } from '../project/media-store';
import { loadLibrary, resetLibraryForTests, WORLDS_KEY } from '../world/world-library';
import { inspectBatch } from './batch-check';
import { initialState, serializeProject } from '../project/project';
import { createWorkflow } from './workflow';
import { captureTemplate, templatePrice } from './workflow-templates';
import { projectDataKeys } from '../project/projects';
const TEST_PROJECT = 'test';
const STORAGE_KEY = projectDataKeys(TEST_PROJECT).project;

vi.mock('@frameout/shared', async original => ({
  ...(await original<typeof import('@frameout/shared')>()),
  createClient: vi.fn(),
}));
vi.mock('../project/media-store', async original => ({
  ...(await original<typeof import('../project/media-store')>()),
  getMedia: vi.fn(),
}));
const client = { generateImage: vi.fn(), submitVideo: vi.fn(), getVideo: vi.fn() };
const config = { ...defaults('ark'), key: 'fixture-key-never-persist' };

function harness() {
  return renderHook(() => {
    const workspace = useWorkspace(TEST_PROJECT);
    const generation = useGeneration({
      getProject: () => workspace.projectRef.current,
      update: workspace.update,
      toast: vi.fn(),
    });
    const workflow = useWorkflow({ ...workspace, generation, toast: vi.fn(), enabled: true });
    return { workspace, generation, workflow };
  });
}
beforeEach(() => {
  resetLibraryForTests();
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(createClient).mockReturnValue(client as unknown as ReturnType<typeof createClient>);
  client.generateImage.mockImplementation(async ({ prompt }) => ({
    src: `https://media.example/${encodeURIComponent(prompt)}.png`,
    provider: 'ark',
    model: 'image-model',
  }));
  client.submitVideo.mockResolvedValue({ id: 'paid-video-1', status: 'queued' });
  client.getVideo.mockResolvedValue({
    id: 'paid-video-1',
    status: 'succeeded',
    src: 'https://media.example/clip.mp4',
  });
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:restored-checkpoint'),
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('persisted creative workflow', () => {
  it('keeps the quoted inputs for every paid submission when shared references change during a capped run', async () => {
    vi.spyOn(consistency, 'encodeReference').mockResolvedValue('fixture-image');
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    act(() =>
      hook.result.current.workspace.update(draft => {
        draft.cards = ['a', 'b', 'c'].map(id => ({
          id,
          kind: 'image',
          src: '/still.webp',
          x: 0,
          y: 0,
          name: id,
        }));
      }),
    );
    act(() => hook.result.current.workflow.plan('first\nsecond', false));
    const budget = 2 * quote(config, 'image', 0)!;
    act(() => hook.result.current.workflow.setBudget(budget));
    let first: (value: unknown) => void = () => {};
    client.generateImage.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          first = resolve;
        }),
    );
    await act(() => hook.result.current.workflow.start());
    await waitFor(() => expect(client.generateImage).toHaveBeenCalledTimes(1));
    act(() =>
      hook.result.current.workspace.update(draft => {
        draft.consistency = { notes: '', references: ['a', 'b', 'c'] };
      }),
    );
    await act(async () =>
      first({ src: 'https://media.example/first.png', provider: 'ark', model: config.imageModel }),
    );
    await waitFor(() =>
      expect(hook.result.current.workspace.project.workflow?.status).toBe('completed'),
    );
    const submitted = client.generateImage.mock.calls.map(([request]) => request.references.length);
    expect(submitted).toEqual([0, 0]);
    expect(submitted.reduce((sum, n) => sum + quote(config, 'image', n)!, 0)).toBe(budget);
  });
  it('enforces a saved batch estimate cap before any generator or checkpoint starts', async () => {
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    act(() => hook.result.current.workflow.plan('wide shot', false));
    act(() => hook.result.current.workflow.setBudget(0));
    await act(async () => hook.result.current.workflow.start());
    expect(createClient).not.toHaveBeenCalled();
    expect(hook.result.current.workspace.project.workflow?.status).toBe('draft');
    expect(hook.result.current.workspace.project.workflow?.checkpointId).toBeUndefined();
    act(() => hook.result.current.workflow.setBudget(undefined));
    await act(async () => hook.result.current.workflow.start());
    await waitFor(() =>
      expect(hook.result.current.workspace.project.workflow?.status).toBe('completed'),
    );
    expect(client.generateImage).toHaveBeenCalledTimes(1);
  });
  it('runs a template with the new project’s first frame and the saved video settings', async () => {
    vi.useFakeTimers();
    const source = initialState();
    const frame = {
      id: 'frame',
      name: '旧角色',
      kind: 'image' as const,
      x: 0,
      y: 0,
      src: 'https://media.example/old.png',
    };
    source.cards = [
      frame,
      {
        ...frame,
        id: 'video',
        name: '开场',
        kind: 'video',
        sourceId: frame.id,
        provider: 'ark',
        job: {
          id: 'old-paid-task',
          provider: 'ark',
          status: 'succeeded',
          prompt: '回头',
          config: { ...config, duration: 8 },
        },
      },
    ];
    const template = captureTemplate('开场模板', source, ['video'], config);
    const hook = harness();
    act(() => {
      hook.result.current.generation.setConfig(config);
      hook.result.current.workspace.update(draft => {
        draft.cards.push({
          ...frame,
          id: 'replacement',
          src: 'https://media.example/new.png',
          storyboard: { seconds: 5, framing: '全景', motion: '推进', dialogue: '台词' },
        });
      });
    });
    act(() =>
      hook.result.current.workflow.prepareTemplate(
        template,
        { [template.slots[0].id]: 'replacement' },
        {},
        { x: 333, y: 777 },
      ),
    );
    expect(hook.result.current.workspace.project.workflow?.origin).toEqual({ x: 333, y: 777 });
    expect(client.submitVideo).not.toHaveBeenCalled();
    await act(async () => hook.result.current.workflow.start());
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(hook.result.current.workspace.project.workflow?.status).toBe('completed');
    expect(client.submitVideo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reference: 'https://media.example/new.png' }),
    );
    expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ duration: 8 }));
    expect(hook.result.current.workspace.project.cards[1]).toMatchObject({
      sourceId: 'replacement',
      x: 333,
      y: 777,
    });
  });
  it('previews without charging, pauses at a different endpoint, and resumes only the remaining step with its own key', async () => {
    const secondConfig = {
      ...defaults('compatible'),
      baseUrl: 'https://second.example/v1',
      key: 'only-for-second',
    };
    const project = initialState();
    project.cards = [config, secondConfig].map((profile, i) => ({
      id: 'old-' + i,
      name: '镜头 ' + i,
      prompt: '拍摄 ' + i,
      provider: profile.provider,
      generationConfig: profile,
      x: 0,
      y: 0,
      kind: 'image',
      src: 'https://media.example/old.png',
    }));
    const template = captureTemplate(
      '双服务',
      project,
      project.cards.map(card => card.id),
      config,
    );
    const first = harness();
    act(() => first.result.current.generation.setConfig(config));
    act(() => first.result.current.workflow.prepareTemplate(template, {}, {}));
    expect(createClient).not.toHaveBeenCalled();
    await act(async () => first.result.current.workflow.start());
    await waitFor(() =>
      expect(first.result.current.workspace.project.workflow?.status).toBe('paused'),
    );
    expect(vi.mocked(createClient).mock.calls.map(([cfg]) => cfg?.key)).toEqual([config.key]);
    expect(first.result.current.workspace.project.workflow?.steps.map(step => step.status)).toEqual(
      ['succeeded', 'queued'],
    );
    await act(async () => first.result.current.workspace.flush());
    first.unmount();
    const resumed = harness();
    act(() =>
      resumed.result.current.generation.setConfig({
        ...secondConfig,
        baseUrl: 'https://wrong.example/v1',
      }),
    );
    await act(async () => resumed.result.current.workflow.start());
    expect(createClient).toHaveBeenCalledTimes(1);
    act(() => resumed.result.current.generation.setConfig(secondConfig));
    await act(async () => resumed.result.current.workflow.start());
    await waitFor(() =>
      expect(resumed.result.current.workspace.project.workflow?.status).toBe('completed'),
    );
    expect(vi.mocked(createClient).mock.calls.map(([cfg]) => [cfg?.baseUrl, cfg?.key])).toEqual([
      [config.baseUrl, config.key],
      [secondConfig.baseUrl, secondConfig.key],
    ]);
  });
  it('reconciles a completed image saved before its step acknowledgement without resubmitting', async () => {
    const project = initialState();
    project.cards = [
      {
        id: 'finished-image',
        name: '已完成首帧',
        x: 0,
        y: 0,
        kind: 'image',
        src: 'https://media.example/saved.png',
      },
    ];
    project.workflow = createWorkflow('已完成首帧', false, config);
    project.workflow.status = 'running';
    project.workflow.steps[0] = {
      ...project.workflow.steps[0],
      status: 'running',
      outputCardId: 'finished-image',
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    await act(async () => hook.result.current.workflow.start());
    await waitFor(() =>
      expect(hook.result.current.workspace.project.workflow?.status).toBe('completed'),
    );
    expect(client.generateImage).not.toHaveBeenCalled();
    expect(client.submitVideo).not.toHaveBeenCalled();
  });
  it('executes a confirmed image-to-video plan with the generated image as its reference', async () => {
    // The video is polled 3 s after it is submitted: the clock is moved on instead of waited for.
    vi.useFakeTimers();
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    act(() => hook.result.current.workflow.plan('穿过森林', true));
    expect(client.generateImage).not.toHaveBeenCalled();
    await act(async () => hook.result.current.workflow.start());
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(hook.result.current.workspace.project.workflow?.status).toBe('completed');
    expect(client.generateImage).toHaveBeenCalledTimes(1);
    expect(client.submitVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: 'https://media.example/' + encodeURIComponent('穿过森林') + '.png',
      }),
    );
    expect(hook.result.current.workspace.project.checkpoints).toHaveLength(1);
    expect(hook.result.current.workspace.project.cards).toHaveLength(2);
    expect(JSON.stringify(serializeProject(hook.result.current.workspace.project))).not.toContain(
      config.key,
    );
  });
  it('pausing lets a submitted shot finish and keeps its result', async () => {
    let submitted!: (result: { id: string; status: string }) => void;
    client.submitVideo.mockReturnValueOnce(
      new Promise(done => {
        submitted = done;
      }),
    );
    vi.useFakeTimers();
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    act(() => hook.result.current.workflow.plan('镜头一', true));
    await act(async () => hook.result.current.workflow.start());
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(client.submitVideo).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.workflow.pause());
    await act(async () => {
      submitted({ id: 'late-paid-task', status: 'queued' });
    });
    // The first poll comes 3 seconds after submitting.
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(hook.result.current.workspace.project.cards[1].job?.status).toBe('succeeded');
    expect(hook.result.current.workspace.project.cards[1].job?.id).toBe('late-paid-task');
    expect(hook.result.current.workspace.project.workflow?.status).toBe('paused');
    expect(client.submitVideo).toHaveBeenCalledTimes(1);
    expect(client.getVideo).toHaveBeenCalledWith(expect.objectContaining({ id: 'late-paid-task' }));
  });
  it('restores a checkpoint, retains an automatic backup and hydrates its stored media', async () => {
    const project = initialState();
    project.checkpoints = [
      {
        id: 'old',
        name: '已保存的第一稿',
        createdAt: 1,
        state: {
          ...initialState(),
          cards: [
            {
              id: 'old-card',
              name: '旧素材',
              x: 10,
              y: 20,
              kind: 'image',
              src: '',
              mediaId: 'old-media',
            },
          ],
        },
      },
    ];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    vi.mocked(getMedia).mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
    const hook = harness();
    act(() => hook.result.current.workspace.restoreCheckpoint('old'));
    await waitFor(() =>
      expect(hook.result.current.workspace.project.cards[0].missingMedia).toBe(false),
    );
    expect(hook.result.current.workspace.project.cards[0].src).toBe('blob:restored-checkpoint');
    expect(hook.result.current.workspace.project.checkpoints).toHaveLength(2);
  });
});

describe('cast references in batch estimates', () => {
  const world = { id: 'port', cast: [{ assetId: 'actor', lookId: 'look' }] };
  const photos = ['media-front', 'media-side'];
  async function sheets(ids = photos) {
    resetLibraryForTests();
    localStorage.setItem(
      WORLDS_KEY,
      JSON.stringify({
        worlds: [{ id: world.id, name: '港口' }],
        assets: [
          {
            id: 'actor',
            worldId: world.id,
            kind: 'character',
            name: '阿蓝',
            aliases: ['蓝姐'],
            looks: [
              {
                id: 'look',
                images: ids.map(mediaId => ({ mediaId, view: '' })),
              },
            ],
          },
        ],
      }),
    );
    await loadLibrary();
  }
  async function plan(text: string, ids = photos) {
    await sheets(ids);
    vi.mocked(getMedia).mockResolvedValue(new Blob(['photo']));
    vi.spyOn(consistency, 'encodeReference').mockImplementation(async card => card.id);
    const hook = harness();
    act(() => {
      hook.result.current.generation.setConfig(config);
      hook.result.current.workspace.update(draft => {
        draft.world = world;
      });
    });
    act(() => hook.result.current.workflow.plan(text, false));
    const project = () => hook.result.current.workspace.project;
    const run = () => project().workflow!;
    const cap = (amount: number) => act(() => hook.result.current.workflow.setBudget(amount));
    const start = () => act(async () => hook.result.current.workflow.start());
    return { hook, project, run, cap, start };
  }
  it('includes automatic references before applying the account multiplier and budget', async () => {
    const profile = { email: 'fixture@example.test', balance_fen: 200, model_markup: 1.5 };
    const account = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ account: profile, token: 'fixture' }));
    vi.stubGlobal('fetch', account);
    try {
      await login(profile.email, 'local', false);
      setSource('image', 'account');
      const { project, run, cap, start } = await plan('阿蓝上船');
      cap(0.9);
      expect(inspectBatch(run(), project())).toMatchObject({ known: 0.93, unknown: 0 });
      await start();
      expect(client.generateImage).not.toHaveBeenCalled();
      expect(run().checkpointId).toBeUndefined();
      expect(account).toHaveBeenCalledOnce();
    } finally {
      cleanup();
      resetAccountForTests();
      vi.unstubAllGlobals();
    }
  });
  it('does not requeue an unquoted retry while the capped run saves its checkpoint', async () => {
    const { hook, run, cap } = await plan('阿蓝上船\n雨停了');
    act(() =>
      hook.result.current.workspace.update(draft => {
        draft.workflow!.status = 'paused';
        draft.workflow!.steps[0].status = 'failed';
      }),
    );
    cap(0.6);
    await act(async () => {
      const starting = hook.result.current.workflow.start();
      hook.result.current.workflow.retry(run().steps[0].id);
      await starting;
    });
    await waitFor(() => expect(run().steps[1].status).toBe('succeeded'));
    expect(run().steps[0].status).toBe('failed');
    expect(client.generateImage).toHaveBeenCalledOnce();
    expect(client.generateImage.mock.calls[0][0].prompt).toContain('雨停了');
  });
  it('counts both automatic pictures before allowing a paid step to start', async () => {
    const { project, run, cap, start } = await plan('蓝姐上船');
    cap(0.6);
    const preview = inspectBatch(run(), project());
    await start();
    expect(client.generateImage).not.toHaveBeenCalled();
    expect(run().checkpointId).toBeUndefined();
    expect(preview).toMatchObject({
      known: 0.62,
      issues: [expect.stringContaining('超过本批限额')],
    });
    cap(0.62);
    await start();
    await waitFor(() => expect(run().status).toBe('completed'));
    expect(client.generateImage).toHaveBeenCalledOnce();
    expect(client.generateImage.mock.calls[0][0].references).toEqual([
      'cast:media-front',
      'cast:media-side',
    ]);
  });
  it('keeps an unverified library out of a capped start and lets the user retry after loading', async () => {
    const { project, run, cap, start } = await plan('阿蓝');
    resetLibraryForTests();
    cap(0.6);
    expect(inspectBatch(run(), project())).toMatchObject({
      unknown: 1,
      issues: [expect.stringContaining('世界观')],
    });
    await start();
    expect(createClient).not.toHaveBeenCalled();
    await waitFor(() => expect(inspectBatch(run(), project()).known).toBe(0.62));
    expect(run().status).toBe('draft');
    expect(run().checkpointId).toBeUndefined();
    expect(createClient).not.toHaveBeenCalled();
  });
  it('reflects edited prompts in the template preview before binding the run', async () => {
    const { project, run } = await plan('远景');
    const step = { ...run().steps[0], config: run().config, inputs: [] };
    const preview = { project: project(), bindings: {}, prompts: { [step.id]: '阿蓝' } };
    expect(templatePrice([step], preview)).toBe('约 ¥0.62');
    expect(templatePrice([step], { ...preview, prompts: {} })).toBe('约 ¥0.60');
    const note = { id: 'note', text: '阿蓝', title: '角色', kind: 'text' as const, x: 0, y: 0 };
    expect(
      templatePrice([{ ...step, textIds: ['slot'] }], {
        project: { ...project(), notes: [note] },
        bindings: { slot: 'note' },
        prompts: {},
      }),
    ).toBe('约 ¥0.62');
  });
  it('adds cast pictures to the explicit references for templates without changing the saved model', async () => {
    const { hook, project, run, cap, start } = await plan('阿蓝');
    act(() =>
      hook.result.current.workspace.update(draft => {
        const workflow = draft.workflow!;
        workflow.templateName = 'boarding';
        workflow.steps[0].config = workflow.config;
        workflow.steps[0].inputs = [{ source: 'card', id: 'scene', role: 'reference' }];
        draft.cards.push({
          id: 'scene',
          name: '码头',
          kind: 'image',
          src: '/still.webp',
          x: 0,
          y: 0,
        });
      }),
    );
    cap(0.62);
    expect(inspectBatch(run(), project()).known).toBe(0.64);
    await start();
    expect(createClient).not.toHaveBeenCalled();
    cap(0.64);
    await start();
    await waitFor(() => expect(run().status).toBe('completed'));
    expect(client.generateImage.mock.calls[0][0].references).toEqual([
      'scene',
      'cast:media-front',
      'cast:media-side',
    ]);
  });
  it.each([
    { change: 'gained', initial: [] },
    { change: 'replaced', initial: ['media-front', 'media-previous'] },
  ])(
    'stops before a second submission if cast pictures are $change during a capped run',
    async ({ initial }) => {
      const { run, cap, start } = await plan('远景\n阿蓝上船', initial);
      cap(initial.length ? 1.22 : 1.2);
      client.generateImage.mockImplementationOnce(async () => {
        await sheets();
        return {
          src: 'https://media.example/first.png',
          provider: 'ark',
          model: config.imageModel,
        };
      });
      await start();
      await waitFor(() => expect(run().status).not.toBe('running'));
      expect(client.generateImage).toHaveBeenCalledOnce();
      expect(run().status).toBe('paused');
      expect(run().steps[1].status).toBe('queued');
      expect(run().steps[1].error).toContain('参考图');
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    },
  );
  it('never silently pays for an incomplete cast in a capped batch, even if loading fails', async () => {
    const { run, cap, start } = await plan('阿蓝上船');
    cap(0.62);
    vi.mocked(getMedia).mockRejectedValueOnce(new Error('unavailable'));
    await start();
    await waitFor(() => expect(run().status).not.toBe('running'));
    expect(client.generateImage).not.toHaveBeenCalled();
    expect(run().status).toBe('paused');
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
    await start();
    await waitFor(() => expect(run().status).toBe('completed'));
    expect(client.generateImage).toHaveBeenCalledOnce();
  });
  it('does not charge an unreadable picture against an uncapped generation', async () => {
    const { run, start } = await plan('蓝姐');
    vi.mocked(getMedia).mockResolvedValueOnce(null);
    await start();
    await waitFor(() => expect(run().status).toBe('completed'));
    expect(client.generateImage.mock.calls[0][0].references).toEqual(['cast:media-side']);
  });
});
