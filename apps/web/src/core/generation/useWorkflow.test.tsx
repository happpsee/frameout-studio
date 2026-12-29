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
import { getMedia } from '../project/media-store';
import { initialState, serializeProject } from '../project/project';
import { createWorkflow } from './workflow';
import { captureTemplate } from './workflow-templates';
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
