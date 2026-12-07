// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ProjectState } from '../../types';
import { initialState } from '../project/project';
import { placeImageCard } from '../generation/failed-image';
import { castInText } from '../world/cast';
import {
  createAsset,
  createWorld,
  loadLibrary,
  resetLibraryForTests,
} from '../world/world-library';
import { readBreakdown } from './breakdown-ai';
import { firstDecision, joinCast, keepPeople, placeShots, waitingShots } from './shot-cards';

vi.mock('../project/media-store', () => ({
  getMedia: vi.fn(async () => null),
  putMedia: vi.fn(async () => 'media-x'),
  discardImportedMedia: vi.fn(async () => {}),
}));
vi.mock('../../platform', () => ({
  isDesktop: () => false,
  desktopBridge: () => undefined,
  storageBridge: () => undefined,
}));

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
});

const reply = (worldName: string) => `好的：\n\`\`\`json
{"shots":[
  {"prompt":"中景，老周从雾里走出来","framing":"中景","motion":"跟拍","seconds":5,"dialogue":"老周：东西带来了？","who":["老周"]},
  {"prompt":"中景，小林举着手电跑来","framing":"中景","motion":"手持","seconds":40,"dialogue":"","who":["小林"]}
],"people":[
  {"name":"周叔","kind":"character","match":"老周","aliases":[],"description":""},
  {"name":"小林","kind":"character","match":"","aliases":["林子"],"description":"短发少年"},
  {"name":"${worldName}码头","kind":"scene","match":"","aliases":[],"description":"雨夜"}
]}
\`\`\``;

it('matches the script’s people to the world, keeps new ones and other names, and places the shots', async () => {
  const world = await createWorld('雾港');
  const zhou = await createAsset(world.id, 'character', '老周');
  const library = await loadLibrary();
  const projectWorld = { id: world.id, cast: [] };
  const breakdown = readBreakdown(reply('雾港'), projectWorld, library);
  expect(breakdown.shots.map(shot => shot.seconds)).toEqual([5, 5]);
  expect(breakdown.people.map(person => [person.name, person.assetId])).toEqual([
    ['老周', zhou.id],
    ['小林', undefined],
    ['雾港码头', undefined],
  ]);
  // A new character joins the world; a new place is left out unless the user says otherwise.
  const decisions = breakdown.people.map(firstDecision);
  expect(decisions.map(decision => decision.kind)).toEqual(['asset', 'new', 'ignore']);
  const entries = await keepPeople(world.id, breakdown.people, decisions);
  const after = await loadLibrary();
  expect(after.assets.find(asset => asset.id === zhou.id)?.aliases).toEqual(['周叔']);
  expect(after.assets.find(asset => asset.name === '小林')?.aliases).toEqual(['林子']);

  const project: ProjectState = { ...initialState(), cards: [], world: { id: world.id, cast: [] } };
  const note = { id: 'note', x: 0, y: 0, kind: 'text' as const, title: '剧本', text: '…' };
  joinCast(project, world.id, entries);
  const ids = placeShots(project, note, breakdown.shots);
  expect(waitingShots(project.cards).map(card => card.id)).toEqual(ids);
  // Later shots that say "周叔" bring in 老周's sheet.
  expect(castInText('周叔点了根烟', project.world, after).map(hit => hit.asset.id)).toEqual([
    zhou.id,
  ]);
  // The picture takes the shot card's place and keeps its number and timing.
  placeImageCard(project, { id: 'image', x: 9, y: 9, name: 'x', src: 'a', kind: 'image' }, ids[0]);
  const image = project.cards.find(card => card.id === 'image')!;
  expect(image).toMatchObject({ name: '镜头 1', storyboard: { seconds: 5, framing: '中景' } });
  expect(waitingShots(project.cards).map(card => card.id)).toEqual([ids[1]]);
});
