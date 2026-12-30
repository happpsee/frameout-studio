import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import type { ProjectState, UpdateProject } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState, serializeProject, restoreProject } from '../project/project';
import { DRAFT_LABEL } from '../canvas/card-links';
import { pendingGrid } from '../storyboard/pending-grid';
import { waitingShots } from '../storyboard/shot-cards';
import { useEngineTasks, type EngineImageRequest } from './useEngineTasks';
import type { EngineTask, EngineEvent, ImageTaskInput } from './engine-tasks';

const fake = vi.hoisted(() => ({
  listener: (_event: EngineEvent) => {},
  add: vi.fn(),
  addVideo: vi.fn(),
  list: vi.fn(),
  ack: vi.fn(),
  put: vi.fn(),
  flush: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('../../platform', async original => ({
  ...(await original<typeof import('../../platform')>()),
  isDesktop: () => true,
}));
vi.mock('./engine-tasks', async original => ({
  ...(await original<typeof import('./engine-tasks')>()),
  addImageTask: fake.add,
  addVideoTask: fake.addVideo,
  listTasks: fake.list,
  acknowledgeTask: fake.ack,
  taskResult: async () => new Blob(['png'], { type: 'image/png' }),
  watchTasks: (listener: typeof fake.listener) => {
    fake.listener = listener;
    return () => {};
  },
}));
vi.mock('../project/media-store', async original => ({
  ...(await original<typeof import('../project/media-store')>()),
  putMedia: fake.put,
}));
let project: ProjectState;
const update: UpdateProject = recipe => {
  project = produce(project, recipe);
};
function mount() {
  const hook = renderHook(() =>
    useEngineTasks({
      projectId: 'P',
      update,
      getProject: () => project,
      flush: fake.flush,
      toast: fake.toast,
    }),
  );
  const request: EngineImageRequest = {
    label: 'AI 生成图片',
    text: '并排',
    prompt: '并排',
    references: [],
    config: { ...defaults('ark'), key: 'test-only' },
    at: { x: 600, y: 0 },
    grid: pendingGrid(project.cards.slice(0, 2), 2, project),
  };
  return {
    ...hook,
    run: (grid = true, signal = new AbortController().signal) =>
      hook.result.current!.run({ ...request, grid: grid ? request.grid : undefined }, signal),
  };
}
const task = (
  { id, context }: ImageTaskInput,
  status: EngineTask['status'] = 'succeeded',
): EngineTask => ({ id, context, status, kind: 'image', needsKey: false });
const snapshot = (...tasks: EngineTask[]) => fake.listener({ type: 'snapshot', tasks });
beforeEach(() => {
  vi.clearAllMocks();
  fake.add.mockReset().mockResolvedValue(undefined);
  fake.list.mockReset();
  fake.flush.mockReset().mockResolvedValue(undefined);
  let n = 0;
  fake.put.mockImplementation(async () => 'media-' + n++);
  project = {
    ...initialState(),
    cards: [0, 1].map(index => ({
      id: 'shot-' + index,
      x: 0,
      y: index * 200,
      name: 'Shot',
      kind: 'image',
      label: DRAFT_LABEL,
      prompt: 'street',
      src: 'data:image/png;base64,AAAA',
      storyboard: { dialogue: '', seconds: 5, motion: '', framing: '远景' },
    })),
  };
  URL.createObjectURL = () => 'blob:grid';
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200, close: vi.fn() }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb =>
    cb(new Blob(['tile'], { type: 'image/png' })),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('releases an orphaned pre-save on a fresh full snapshot but never during a local handoff', async () => {
  const view = mount();
  let release!: () => void;
  fake.flush.mockImplementationOnce(
    () =>
      new Promise<void>(ok => {
        release = ok;
      }),
  );
  const controller = new AbortController();
  let aborted!: Promise<unknown>;
  act(() => {
    aborted = view.run(true, controller.signal).catch(error => error);
  });
  const saved = serializeProject(project);
  act(() => snapshot());
  expect(waitingShots(project.cards)).toHaveLength(0);
  expect(fake.add).not.toHaveBeenCalled();
  view.unmount();
  controller.abort();
  release();
  expect(await aborted).toBeInstanceOf(Error);
  expect(fake.add).not.toHaveBeenCalled();
  project = restoreProject(saved);
  mount();
  expect(waitingShots(project.cards)).toHaveLength(0);
  act(() => fake.listener({ type: 'removed', id: 'other' }));
  expect(waitingShots(project.cards)).toHaveLength(0);
  act(() => snapshot());
  expect(waitingShots(project.cards)).toHaveLength(2);
  expect(project.cards[2].job?.error).toMatch(/核对/);
  expect(fake.add).not.toHaveBeenCalled();
  expect(fake.ack).not.toHaveBeenCalled();
  expect(fake.toast).toHaveBeenCalledOnce();
  act(() => snapshot());
  expect(fake.toast).toHaveBeenCalledOnce();
});

it('queries the local list after a lost acceptance response, never resubmitting or dropping the original', async () => {
  const view = mount();
  fake.add.mockRejectedValueOnce(new TypeError('response lost'));
  fake.list.mockImplementation(async () => [task(fake.add.mock.calls[0][0])]);
  await act(async () => {
    await view.run();
  });
  expect(fake.add).toHaveBeenCalledOnce();
  expect(fake.list).toHaveBeenCalledOnce();
  expect(fake.ack).toHaveBeenCalledOnce();
  expect(project.cards.map(card => card.mediaId)).toEqual(['media-1', 'media-2', 'media-0']);
});

it('keeps the placeholder on an inconclusive submit and accepts late evidence after an empty snapshot', async () => {
  const view = mount();
  fake.add.mockRejectedValueOnce(new TypeError('response lost'));
  fake.list.mockRejectedValueOnce(new TypeError('offline'));
  await act(async () => {
    await view.run();
  });
  expect(waitingShots(project.cards)).toHaveLength(0);
  expect(project.cards[2].job?.error).toMatch(/核对/);
  act(() => snapshot());
  expect(waitingShots(project.cards)).toHaveLength(2);
  const input = fake.add.mock.calls[0][0];
  act(() => snapshot(task(input, 'queued')));
  expect(waitingShots(project.cards)).toHaveLength(0);
  await act(async () => snapshot(task(input)));
  await waitFor(() => expect(fake.ack).toHaveBeenCalledOnce());
  expect(project.cards[2].mediaId).toBe('media-0');
  expect(fake.add).toHaveBeenCalledOnce();
});

it('restores the original cut when the engine rejects a replacement before enqueueing', async () => {
  const view = mount();
  const original = project.cards[0];
  project.sequence = [{ id: 'intro', cardId: original.id, duration: 3 }];
  fake.add.mockRejectedValueOnce(new Error('no'));
  await act(async () => {
    await expect(
      view.result.current!.run(
        {
          replace: original.id,
          label: 'AI 生成图片',
          text: '雨',
          prompt: '雨',
          references: [],
          config: { ...defaults('ark'), key: 'test-only' },
          at: { x: 0, y: 0 },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow('no');
  });
  expect(project.cards.find(item => item.id === project.sequence[0].cardId)).toEqual(original);
  expect(fake.add).toHaveBeenCalledOnce();
});

it('keeps the draft cut until the video queue accepts its replacement', async () => {
  const view = mount();
  const source = project.cards[0];
  project.sequence = [{ id: 'intro', cardId: source.id, duration: 3 }];
  const run = () =>
    view.result.current!.runVideo(
      {
        text: '雨',
        prompt: '雨',
        config: defaults('ark'),
        at: { x: 0, y: 0 },
        replace: source.id,
      },
      new AbortController().signal,
    );
  fake.addVideo.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(undefined);
  await act(async () => {
    await expect(run()).rejects.toThrow('no');
    expect(project.cards.find(item => item.id === project.sequence[0].cardId)).toEqual(source);
    expect(
      project.selected === null || project.cards.some(item => item.id === project.selected),
    ).toBe(true);
    const accepted = run();
    await Promise.resolve();
    const input = fake.addVideo.mock.calls[1][0];
    expect(project.sequence[0].cardId).toBe(input.context.cardId);
    fake.listener({ type: 'task', task: { ...task(input), kind: 'video' } });
    await accepted;
  });
  expect(project.cards.find(item => item.id === project.sequence[0].cardId)?.kind).toBe('video');
  expect(fake.addVideo).toHaveBeenCalledTimes(2);
});

it('does not change the existing rejection path for images outside a grid', async () => {
  const view = mount();
  fake.add.mockRejectedValueOnce(new Error('no'));
  await act(async () => {
    await expect(view.run(false)).rejects.toThrow('no');
  });
  expect(project.cards).toHaveLength(2);
  expect(fake.list).not.toHaveBeenCalled();
});

it('uses an empty read-only queue result to release a lost handoff, with a warning and no retry', async () => {
  const view = mount();
  fake.add.mockRejectedValueOnce(new TypeError('response lost'));
  fake.list.mockResolvedValueOnce([]);
  await act(async () => {
    const outcome = await view.run();
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/核对/);
  });
  expect(waitingShots(project.cards)).toHaveLength(2);
  expect(project.cards[2].job?.grid).toBeDefined();
  expect(fake.add).toHaveBeenCalledOnce();
  expect(fake.list).toHaveBeenCalledOnce();
  expect(fake.ack).not.toHaveBeenCalled();
});

it('keeps live completion when an earlier queue read returns empty after the event', async () => {
  const view = mount();
  fake.add.mockRejectedValueOnce(new TypeError('response lost'));
  fake.list.mockImplementationOnce(async () => {
    const input = fake.add.mock.calls[0][0];
    fake.listener({ type: 'task', task: task(input) });
    return [];
  });
  await act(async () => {
    expect((await view.run()).ok).toBe(true);
  });
  expect(fake.add).toHaveBeenCalledOnce();
  expect(fake.list).toHaveBeenCalledOnce();
  expect(fake.ack).toHaveBeenCalledOnce();
  expect(fake.put).toHaveBeenCalledTimes(3);
  expect(project.cards[2].job).toBeUndefined();
});

it('checks the real queue reader with only a local GET and no credentials or generation body', async () => {
  const api = await vi.importActual<typeof import('./engine-tasks')>('./engine-tasks');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ tasks: [] }))
    .mockResolvedValueOnce(Response.json({ tasks: [null] }));
  vi.stubGlobal('fetch', fetch);
  await expect(api.listTasks()).resolves.toEqual([]);
  await expect(api.listTasks()).rejects.toThrow('Invalid task list');
  for (const [path, init] of fetch.mock.calls) {
    expect(path).toBe('/api/tasks');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  }
});
