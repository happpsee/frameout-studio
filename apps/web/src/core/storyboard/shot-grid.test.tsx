import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState } from '../project/project';
import { projectCost } from '../generation/pricing';
import { useEngineTasks } from '../generation/useEngineTasks';
import type { EngineEvent } from '../generation/engine-tasks';
import { useGeneration } from '../generation/useGeneration';
import { DRAFT_LABEL } from '../canvas/card-links';
import { fillGrid, planGrid, minSide } from './shot-grid';
import { outdatedCards } from './outdated';
import { frameLine } from './input-versions';
import ShotGrid from './ShotGrid';

const engine = vi.hoisted(() => ({ listener: (_event: EngineEvent) => {}, add: vi.fn() }));
vi.mock('../../platform', async importOriginal => ({
  ...(await importOriginal<typeof import('../../platform')>()),
  isDesktop: () => true,
}));
vi.mock('../generation/engine-tasks', async importOriginal => ({
  ...(await importOriginal<typeof import('../generation/engine-tasks')>()),
  giveKey: async () => {},
  addImageTask: engine.add,
  taskResult: async () => new Blob(['png'], { type: 'image/png' }),
  acknowledgeTask: async () => {},
  watchTasks: (listener: (event: EngineEvent) => void) => {
    engine.listener = listener;
    return () => {};
  },
}));

const fake = vi.hoisted(() => ({ draw: vi.fn(), put: vi.fn(), discard: vi.fn(), close: vi.fn() }));
vi.mock('../project/media-store', async importOriginal => ({
  ...(await importOriginal<typeof import('../project/media-store')>()),
  putMedia: fake.put,
  discardImportedMedia: fake.discard,
}));
vi.mock('../project/project-backup', async importOriginal => ({
  ...(await importOriginal<typeof import('../project/project-backup')>()),
  readCardMedia: vi.fn(async () => new Blob(['image'])),
}));
const shots = (count: number) =>
  Array.from({ length: count }, (_, i): Card => ({
    id: 'shot-' + i,
    kind: 'image',
    name: '镜头 ' + i,
    label: DRAFT_LABEL,
    prompt: '第' + i + '幕',
    src: 'placeholder',
    x: 320 * (i % 2),
    y: 270 * Math.floor(i / 2),
    storyboard: { seconds: 5, framing: '远景', motion: '推进', dialogue: '再见', angle: '俯拍' },
  }));
const config = { ...defaults('ark'), key: 'test-only' };
const master: Card = {
  id: 'grid',
  kind: 'image',
  name: 'grid',
  x: 0,
  y: 480,
  src: 'blob:sample',
  generatedAt: '2026-01-01',
  provider: 'ark',
  model: config.imageModel,
  size: config.imageSize,
};
let project: ProjectState;
const update: UpdateProject = recipe => {
  project = produce(project, recipe);
};
beforeEach(() => {
  project = { ...initialState(), cards: shots(3) };
  let next = 0;
  fake.put.mockReset().mockImplementation(async () => 'tile-' + next++);
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 801, height: 451, close: fake.close })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: fake.draw,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback =>
    callback(new Blob(['cell'], { type: 'image/png' })),
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('pads a square in reading order, uses visual directions, and prices one request', () => {
  const plan = planGrid(project.cards, 3, project, config, null);
  expect(plan.prompt).toContain('3 行 × 3 列');
  expect(plan.prompt).toContain('第 1 行第 1 列：第0幕；景别：远景；机位：俯拍');
  expect(plan.prompt).not.toContain('推进');
  expect(plan.prompt.match(/留白/g)).toHaveLength(6);
  expect(plan.price).toBe(0.6);
  expect(minSide(10)).toBe(4);
  expect(() => planGrid(shots(5), 2, project, config, null)).toThrow();
  expect(() => planGrid(shots(65), 9, project, config, null)).toThrow();
  expect(planGrid(shots(4), 2, project, defaults('fal'), null).price).toBeNull();
});

it('previews without billing and turns a single paid result into three original cards plus the master', async () => {
  const original = project.cards;
  const generate = vi.fn(async (_source, request) => {
    update(draft => {
      draft.cards.push(master);
    });
    request.onCard(master.id);
  });
  const generation = { config, generate } as unknown as ReturnType<typeof useGeneration>;
  render(
    <ShotGrid
      ids={original.map(c => c.id)}
      project={project}
      getProject={() => project}
      update={update}
      generation={generation}
      busy={false}
      toast={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '按宫格一起出' }));
  expect(generate).not.toHaveBeenCalled();
  expect(screen.getByText(/预计.*0.60/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '生成 1 张并切分' }));
  await waitFor(() => expect(project.cards[2].mediaId).toBe('tile-2'));
  expect(generate).toHaveBeenCalledTimes(1);
  expect(project.cards).toHaveLength(4);
  expect(projectCost(project.cards)).toBe(0.6);
  for (const [i, old] of original.entries()) {
    expect(project.cards[i]).toMatchObject({
      id: old.id,
      name: old.name,
      x: old.x,
      y: old.y,
      storyboard: old.storyboard,
      prompt: old.prompt,
      mediaId: 'tile-' + i,
      lineAtGeneration: frameLine(old),
    });
  }
  expect(fake.draw.mock.calls.map(call => call.slice(1, 5))).toEqual([
    [0, 0, 400, 225],
    [400, 0, 401, 225],
    [0, 225, 400, 226],
  ]);
  expect(fake.close).toHaveBeenCalledOnce();
  expect(outdatedCards(project, null).size).toBe(0);
  update(draft => {
    draft.cards[1].storyboard!.dialogue = '改过的台词';
  });
  expect([...outdatedCards(project, null)]).toEqual([[original[1].id, 'line']]);
});

it('does not partially overwrite the storyboard on storage failure or concurrent edits', async () => {
  const original = project.cards;
  update(draft => {
    draft.cards.push(master);
  });
  fake.put.mockResolvedValueOnce('temporary').mockRejectedValueOnce(new Error('disk'));
  await expect(fillGrid(master, original, 2, update)).rejects.toThrow('disk');
  expect(fake.discard).toHaveBeenCalledWith('temporary');
  expect(project.cards).toEqual([...original, master]);
  update(draft => {
    draft.cards[2].prompt = 'edited';
  });
  await expect(fillGrid(master, original, 2, update)).rejects.toThrow();
  expect(project.cards[2].prompt).toBe('edited');
  expect(project.cards[0].label).toBe(DRAFT_LABEL);
  expect(fake.discard).toHaveBeenCalledTimes(4);
});

it('waits for the desktop engine task, then splits the completed master exactly once', async () => {
  URL.createObjectURL = () => 'blob:master';
  function Studio() {
    const tasks = useEngineTasks({ projectId: 'p1', update });
    const generation = useGeneration({
      getProject: () => project,
      update,
      toast: vi.fn(),
      engine: tasks,
    });
    return (
      <>
        <button onClick={() => generation.setConfig(config)}>connect</button>
        <ShotGrid
          project={project}
          ids={project.cards.slice(0, 3).map(card => card.id)}
          getProject={() => project}
          update={update}
          busy={generation.active}
          generation={generation}
          toast={vi.fn()}
        />
      </>
    );
  }
  render(<Studio />);
  fireEvent.click(screen.getByText('connect'));
  fireEvent.click(screen.getByText('按宫格一起出'));
  fireEvent.click(screen.getByText('生成 1 张并切分'));
  await waitFor(() => expect(engine.add).toHaveBeenCalledOnce());
  const pending = project.cards[3];
  expect(pending.job?.status).toBe('queued');
  expect(fake.draw).not.toHaveBeenCalled();
  const event: EngineEvent = {
    type: 'task',
    task: {
      id: pending.job!.id,
      kind: 'image',
      status: 'succeeded',
      needsKey: false,
      context: { projectId: 'p1', cardId: pending.id, label: 'AI 生成图片' },
    },
  };
  await act(async () => {
    engine.listener(event);
    engine.listener(event);
  });
  await waitFor(() => expect(project.cards[2].mediaId).toBe('tile-3'));
  expect(project.cards[3].job).toBeUndefined();
  expect(project.cards[3].mediaId).toBe('tile-0');
  expect(fake.draw).toHaveBeenCalledTimes(3);
  expect(engine.add).toHaveBeenCalledOnce();
});
