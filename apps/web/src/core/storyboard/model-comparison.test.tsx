import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY_PREFIX, createClient } from '@frameout/shared';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import {
  login,
  resetAccountForTests,
  saveWanKey,
  saveKlingKey,
  setSource,
} from '../../shell/settings/account';
import { shotTakes, switchShotTake } from '../film/shot-takes';
import { useGeneration } from '../generation/useGeneration';
import { useEngineTasks } from '../generation/useEngineTasks';
import type { EngineEvent } from '../generation/engine-tasks';
import { initialState, serializeProject } from '../project/project';
import { frameLine } from './input-versions';
import { comparisonModels, comparisonRows } from './model-comparison';
import CompareModels from './CompareModels';

const fake = vi.hoisted(() => ({
  desktop: false,
  add: vi.fn(),
  listener: (_event: EngineEvent) => {},
  submitVideo: vi.fn(),
  getVideo: vi.fn(),
}));
vi.mock('@frameout/shared', async original => ({
  ...(await original<typeof import('@frameout/shared')>()),
  createClient: vi.fn(() => ({ submitVideo: fake.submitVideo, getVideo: fake.getVideo })),
}));
vi.mock('../../platform', async original => ({
  ...(await original<typeof import('../../platform')>()),
  isDesktop: () => fake.desktop,
}));
vi.mock('../generation/engine-tasks', async original => ({
  ...(await original<typeof import('../generation/engine-tasks')>()),
  giveKey: async () => {},
  addVideoTask: fake.add,
  taskResult: async () => new Blob(['clip'], { type: 'video/mp4' }),
  acknowledgeTask: async () => {},
  watchTasks: (listener: (event: EngineEvent) => void) => {
    fake.listener = listener;
    return () => {};
  },
}));
vi.mock('../project/media-store', async original => ({
  ...(await original<typeof import('../project/media-store')>()),
  putMedia: async () => 'test-media',
}));
const config = { ...defaults('ark'), key: 'ark-test-only', resolution: '1080p' };
const frames = [0, 1].map((i): Card => ({
  id: 'frame-' + i,
  name: '镜头 ' + (i + 1),
  kind: 'image',
  x: 350 * i,
  y: 120,
  src: 'https://media.example/frame-' + i + '.png',
  prompt: '候车',
  storyboard: { framing: '远景', seconds: 5, motion: '推进', dialogue: '再见' },
}));
let project: ProjectState;
const update: UpdateProject = recipe => {
  const next = structuredClone(project);
  recipe(next);
  project = next;
};
const complete = { id: 'task-1', status: 'succeeded', src: 'https://media.example/result.mp4' };
const plan = () =>
  comparisonRows(frames, comparisonModels(config, frames).slice(0, 2), project.cards);
function harness() {
  const hook = renderHook(() => {
    const engine = useEngineTasks({
      projectId: 'p1',
      update,
      getProject: () => project,
      flush: async () => {},
    });
    return useGeneration({ getProject: () => project, update, toast: vi.fn(), engine });
  });
  act(() => hook.result.current.setConfig(config));
  return hook;
}

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  project = { ...initialState(), cards: structuredClone(frames) };
  fake.desktop = false;
  fake.submitVideo.mockReset();
  vi.mocked(createClient).mockClear();
  await saveWanKey('wan-test-only', false);
  setSource('video', 'wan');
});
afterEach(() => {
  cleanup();
  resetAccountForTests();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('shows model and total prices before billing, guards missing keys and limits selection to two or three models', async () => {
  const { result } = harness();
  const compare = vi.fn();
  render(
    <CompareModels
      ids={frames.map(f => f.id)}
      cards={frames}
      generation={{ ...result.current, compare }}
      settings={vi.fn()}
      busy={false}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '多模型对比' }));
  expect(screen.getByText('¥37.40')).toBeTruthy();
  expect(screen.getByText('预计合计 ¥42.40')).toBeTruthy();
  const confirm = screen.getByText('付费生成并对比') as HTMLButtonElement;
  const [ark, wan, kling, minimax] = screen.getAllByRole('checkbox') as HTMLInputElement[];
  fireEvent.click(ark);
  expect(confirm.disabled).toBe(true);
  fireEvent.click(ark);
  fireEvent.click(kling);
  expect(minimax.disabled).toBe(true);
  expect(confirm.disabled).toBe(true);
  expect(screen.getByText('预计合计 ¥47.40')).toBeTruthy();
  await act(async () => saveKlingKey('kling-test-only', false));
  expect(confirm.disabled).toBe(false);
  expect(wan.checked).toBe(true);
  expect(compare).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(compare).toHaveBeenCalledOnce();
  expect(compare.mock.calls[0][0].map((row: unknown[]) => row.length)).toEqual([3, 3]);
});

it('runs providers together for each shot, keeps prices, sources and credentials separate and lets the cut choose a take', async () => {
  let resolve!: (value: typeof complete) => void;
  const pending = new Promise<typeof complete>(done => {
    resolve = done;
  });
  fake.submitVideo
    .mockReturnValueOnce(pending)
    .mockReturnValueOnce(pending)
    .mockResolvedValue(complete);
  const hook = harness();
  let running!: Promise<void>;
  await act(async () => {
    running = hook.result.current.compare(plan());
  });
  await act(async () => hook.result.current.compare(plan()));
  expect(fake.submitVideo).toHaveBeenCalledTimes(2);
  expect(
    vi.mocked(createClient).mock.calls.map(([c]) => [c?.provider, c?.key, c?.duration]),
  ).toEqual([
    ['ark', config.key, 5],
    ['dashscope', 'wan-test-only', 5],
  ]);
  for (const [item] of fake.submitVideo.mock.calls) {
    expect(item.reference).toBe(frames[0].src);
    expect(item.prompt).toContain('台词：再见');
  }
  await act(async () => {
    resolve(complete);
    await running;
  });
  expect(fake.submitVideo).toHaveBeenCalledTimes(4);
  const [a, b, c, d] = project.cards.slice(2);
  expect(a.x).toBeLessThan(b.x);
  expect(c.x).toBe(a.x);
  expect(d.x).toBe(b.x);
  expect(a.y).toBe(b.y);
  expect(c.y).toBeGreaterThan(a.y);
  expect(a.lineAtGeneration).toEqual(frameLine(frames[0]));
  expect(shotTakes(project.cards, a)).toEqual([a, b]);
  project.sequence = [{ id: 'cut', cardId: a.id, duration: 5 }];
  switchShotTake(project, 'cut', b.id);
  expect(project.sequence[0].cardId).toBe(b.id);
  expect(project.cards).toHaveLength(6);
  expect(JSON.stringify(serializeProject(project))).not.toMatch(/(ark|wan)-test-only/);
  expect(hook.result.current.config.provider).toBe('ark');
});

it('pauses both late IDs on stop and does not start another row', async () => {
  let resolve!: (value: typeof complete) => void;
  fake.submitVideo.mockReturnValue(
    new Promise<typeof complete>(done => {
      resolve = done;
    }),
  );
  const hook = harness();
  let running!: Promise<void>;
  await act(async () => {
    running = hook.result.current.compare(plan());
  });
  act(() => hook.result.current.stop());
  await act(async () => {
    resolve(complete);
    await running;
  });
  expect(fake.submitVideo).toHaveBeenCalledTimes(2);
  expect(project.cards.slice(2).map(c => [c.job?.id, c.job?.status])).toEqual([
    ['task-1', 'paused'],
    ['task-1', 'paused'],
  ]);
  expect(fake.getVideo).not.toHaveBeenCalled();
});

it('keeps the other takes after an ambiguous submission failure without resending it', async () => {
  fake.submitVideo.mockRejectedValueOnce(new Error('lost network')).mockResolvedValue(complete);
  const hook = harness();
  await act(async () => hook.result.current.compare(plan()));
  expect(fake.submitVideo).toHaveBeenCalledTimes(4);
  expect(project.cards.slice(2).map(c => c.job?.status)).toEqual([
    'paused',
    'succeeded',
    'succeeded',
    'succeeded',
  ]);
});

it('routes parallel desktop jobs to their own named placeholders when results arrive in reverse order', async () => {
  fake.desktop = true;
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:video';
      static revokeObjectURL = () => {};
    },
  );
  const hook = harness();
  let running!: Promise<void>;
  await act(async () => {
    running = hook.result.current.compare(plan().slice(0, 1));
  });
  await waitFor(() => expect(fake.add).toHaveBeenCalledTimes(2));
  expect(fake.add.mock.calls.map(([task]) => [task.provider, task.apiKey])).toEqual([
    ['ark', config.key],
    ['dashscope', 'wan-test-only'],
  ]);
  const [ark, wan] = project.cards.slice(2);
  expect(ark.name).toContain('Seedance');
  expect(wan.name).toContain('万相');
  expect(ark.x).toBeLessThan(wan.x);
  await act(async () => {
    for (const card of [wan, ark]) {
      fake.listener({
        type: 'task',
        task: {
          id: card.job!.id,
          kind: 'video',
          status: 'succeeded',
          needsKey: false,
          context: { projectId: 'p1', cardId: card.id, label: 'AI 生成视频' },
        },
      });
    }
    await running;
  });
  expect(shotTakes(project.cards, project.cards[2])).toHaveLength(2);
  expect(project.cards[2].lineAtGeneration).toEqual(frameLine(frames[0]));
  expect(fake.submitVideo).not.toHaveBeenCalled();
});

it('requires sign-in for account billing, without falling back to configured personal keys', async () => {
  setSource('video', 'account');
  expect(comparisonModels(config, frames).some(m => m.ready)).toBe(false);
  expect(plan).toThrow();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        account: { email: 'test@example.com', balance_fen: 100 },
        token: 'user-token',
      }),
    ),
  );
  await login('test@example.com', 'test-only', false);
  const models = comparisonModels(config, frames);
  for (const model of models) {
    expect(model.ready).toBe(true);
    expect(model.price).toBeNull();
    expect(model.variants[0].config.key).toBe(ACCOUNT_KEY_PREFIX + 'user-token');
    expect(model.variants[0].config.provider).toBe(model.provider);
  }
  expect(() => comparisonRows(frames, models, project.cards)).toThrow();
});

it('shows the team payer and uses only that project for every account model', async () => {
  setSource('video', 'account');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'member-only',
        account: { id: 2, email: 'viewer@example.test', balance_fen: 200, model_markup: 1.5 },
      }),
    ),
  );
  await login('viewer@example.test', 'test-only', false);
  const teamBilling = { team_id: 'team1', user_id: 2, project_id: 'p1', project_title: 'one' };
  const { result } = harness();
  const profile = { ...config, teamBilling };
  const compare = vi.fn();
  render(
    <CompareModels
      ids={frames.map(f => f.id)}
      cards={frames}
      generation={{ ...result.current, config: profile, compare }}
      settings={vi.fn()}
      busy={false}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '多模型对比' }));
  expect(screen.getByText(/团队钱包/)).toBeTruthy();
  expect(screen.getByText('预计合计 ¥63.60')).toBeTruthy();
  for (const model of comparisonModels(profile, frames)) {
    for (const clip of model.variants) expect(clip.config.teamBilling).toEqual(teamBilling);
  }
});

it('does not start a team comparison after switching the project to personal billing', async () => {
  setSource('video', 'account');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'member-only',
        account: { id: 2, email: 'viewer@example.test', balance_fen: 200, model_markup: 1 },
      }),
    ),
  );
  await login('viewer@example.test', 'test-only', false);
  const old = {
    ...config,
    teamBilling: { team_id: 'team1', user_id: 2, project_id: 'p1', project_title: 'one' },
  };
  const rows = comparisonRows(frames, comparisonModels(old, frames).slice(0, 2), project.cards);
  const { result } = harness();
  await act(async () => result.current.compare(rows));
  expect(fake.submitVideo).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('stops an own-key batch before the next shot if the video payment source changes', async () => {
  const { result } = harness();
  fake.submitVideo.mockImplementation(async () => {
    setSource('video', 'account');
    return complete;
  });
  await act(async () => result.current.compare(plan()));
  expect(fake.submitVideo).toHaveBeenCalledTimes(2);
});
