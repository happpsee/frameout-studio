// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { DRAFT_LABEL } from '../canvas/card-links';
import { failedImageCard, placeImageCard } from '../generation/failed-image';
import { createWorkflow, restoreWorkflow } from '../generation/workflow';
import { blankBook, blankShot } from '../production/book';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { castEntries } from '../world/cast';
import {
  addLook,
  createAsset,
  createWorld,
  loadLibrary,
  resetLibraryForTests,
  setLookImage,
  updateAsset,
  updateLook,
} from '../world/world-library';
import { boardLine, frameLine } from './input-versions';
import { outdatedCards } from './outdated';
import { videoPlan } from './shot-videos';

vi.mock('../project/media-store', () => ({
  putMedia: vi.fn(async () => 'media-' + crypto.randomUUID()),
  discardImportedMedia: vi.fn(async () => {}),
}));

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
});

function frame(id: string, props: Partial<Card> = {}): Card {
  return {
    id,
    name: id,
    x: 0,
    y: 0,
    src: '/assets/still-city.webp',
    provider: 'ark',
    kind: 'image',
    ...props,
  };
}
const shot = { seconds: 5, framing: '近景', motion: '跟拍', dialogue: '小林：船来了。' };
const config = defaults('ark');

it('tracks each look across projects, including cards saved before the first edit', async () => {
  const world = await createWorld('雾港');
  const asset = await createAsset(world.id, 'character', '小林', new Blob(['before']));
  const look = asset.looks[0];
  const other = await addLook(asset.id, '老年');
  const cast = castEntries([{ asset, look }]);
  const cards = [
    frame('first', { cast }),
    frame('video', { kind: 'video', sourceId: 'first' }),
    frame('legacy', { cast: [{ assetId: asset.id, lookId: look.id }] }),
    frame('elder', { cast: castEntries([{ asset, look: other }]) }),
    frame('unrelated'),
  ];
  const saved = serializeProject({ ...initialState(), cards });
  expect(outdatedCards({ cards }, await loadLibrary()).size).toBe(0);
  await setLookImage(asset.id, look.id, '正面', new Blob(['after']));
  resetLibraryForTests();
  const project = restoreProject(saved);
  expect(outdatedCards(project, null).size).toBe(0);
  const library = await loadLibrary();
  const current = library.assets[0];
  project.cards.push(
    frame('remade', { cast: castEntries([{ asset: current, look: current.looks[0] }]) }),
  );
  expect(outdatedCards(project, library)).toEqual(
    new Map([
      ['first', 'cast'],
      ['legacy', 'cast'],
      ['video', 'frame'],
    ]),
  );
  await updateAsset(asset.id, { description: '戴着眼镜' });
  expect(outdatedCards(project, await loadLibrary()).size).toBe(5);
  await updateAsset(asset.id, { description: '' });
  await updateLook(asset.id, other.id, { description: '白发' });
  expect([...outdatedCards(project, await loadLibrary()).keys()].sort()).toEqual([
    'elder',
    'first',
    'legacy',
    'video',
  ]);
  await updateLook(asset.id, other.id, { description: '' });
  expect(outdatedCards(project, await loadLibrary()).size).toBe(3);
});

it('keeps a line per take, clears on undo and does not mutate or queue the old results', () => {
  const project = initialState();
  project.cards.push(frame('draft', { label: DRAFT_LABEL, storyboard: { ...shot } }));
  placeImageCard(project, frame('A'), 'draft');
  const picture = project.cards[0];
  const step = videoPlan([picture], ['走向码头'], config).steps[0];
  expect(step.lineAtGeneration).toEqual({ frameId: 'A', revision: expect.any(Number) });
  project.cards.push(
    frame('old', { kind: 'video', sourceId: 'A', lineAtGeneration: step.lineAtGeneration }),
  );
  picture.storyboard!.dialogue = '小林：船走了。';
  project.cards.push(
    frame('new', { kind: 'video', sourceId: 'A', lineAtGeneration: frameLine(picture) }),
  );
  const restored = restoreProject(serializeProject(project));
  const before = structuredClone(restored);
  expect(outdatedCards(restored, null)).toEqual(
    new Map([
      ['A', 'line'],
      ['old', 'line'],
    ]),
  );
  expect(restored).toEqual(before);
  restored.cards[0].storyboard!.dialogue = shot.dialogue;
  expect(outdatedCards(restored, null)).toEqual(new Map([['new', 'line']]));
});

it('restores legacy storyboards, skipping drafts, jobs without a result and audio', () => {
  const failed = failedImageCard('雨', '测试失败', config, { x: 0, y: 0 });
  const project = restoreProject({
    ...initialState(),
    cards: [
      frame('A', { storyboard: { ...shot } }),
      frame('old', { kind: 'video', sourceId: 'A' }),
      frame('draft', { label: DRAFT_LABEL, sourceId: 'A' }),
      frame('audio', { kind: 'audio', sourceId: 'A' }),
      frame('job', { kind: 'video', sourceId: 'A', job: { ...failed.job, status: 'running' } }),
      { ...failed, sourceId: 'A' },
    ],
  });
  expect(outdatedCards(project, null).size).toBe(0);
  project.cards[0].storyboard!.dialogue = '';
  expect([...outdatedCards(project, null).keys()]).toEqual(['A', 'old']);
});

it('binds both production steps to the chosen episode and shot through plan restore', () => {
  const production = blankBook();
  const first = { ...blankShot(), dialogue: '到了。', action: '下船' };
  const second = { ...first };
  production.script.episodes = [
    { id: 'a', title: '第一集', shots: [first] },
    { id: 'b', title: '第二集', shots: [second] },
  ];
  const line = boardLine('a', first);
  const plan = createWorkflow('下船', true, config, [{ duration: 5, lineAtGeneration: line }]);
  const steps = restoreWorkflow(plan)!.steps;
  expect(steps.map(step => step.lineAtGeneration)).toEqual([line, line]);
  const cards = steps.map(step =>
    frame(step.id, { kind: step.mode, lineAtGeneration: step.lineAtGeneration }),
  );
  second.dialogue = '第二集改了';
  expect(outdatedCards({ cards, production }, null).size).toBe(0);
  first.dialogue = '第一集改了';
  const restored = restoreProject(serializeProject({ ...initialState(), cards, production }));
  expect(outdatedCards(restored, null).size).toBe(2);
  first.dialogue = '到了。';
  expect(outdatedCards({ cards, production }, null).size).toBe(0);
});
