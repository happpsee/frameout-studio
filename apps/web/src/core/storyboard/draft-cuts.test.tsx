import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import type { Card } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { draftCard } from '../canvas/card-links';
import { failedImageCard, placeImageCard } from '../generation/failed-image';
import { filmPlan } from '../film/film-plan';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { useStoryboard } from './useStoryboard';

vi.mock('../world/useWorldLibrary', () => ({ useWorldLibrary: () => null }));
afterEach(cleanup);

const drawing: Card = {
  id: 'picture',
  name: '雨',
  kind: 'image',
  src: 'data:image/png;base64,AA==',
  x: 0,
  y: 0,
};
function scene() {
  const project = initialState();
  const waiting: Card = {
    ...draftCard('picture', { x: 12, y: 36 }),
    id: 'frame',
    role: 'scene',
    prompt: '雨',
    storyboard: { seconds: 3, dialogue: '雨停了', framing: '', motion: '' },
  };
  project.cards = [
    drawing,
    waiting,
    {
      ...draftCard('frame', { x: 100, y: 36 }),
      id: 'next',
      linkNames: { frame: '空镜' },
    },
    { ...drawing, id: 'voice', kind: 'audio', src: 'data:audio/wav;base64,AA==' },
  ];
  project.consistency = { notes: '', references: ['picture', 'frame'] };
  project.selected = waiting.id;
  project.sequence = [
    { id: 'intro', cardId: 'picture', duration: 2 },
    { id: 'shot', cardId: 'frame', duration: 3, fadeIn: 0.5 },
    { id: 'again', cardId: 'frame', duration: 1 },
  ];
  project.subtitles = [
    { id: 'sub', text: '雨停了', at: 0, length: 1, follow: { shotId: 'shot', time: 1 } },
  ];
  project.sounds = [
    {
      id: 'line',
      cardId: 'voice',
      mode: 'mix',
      from: 0,
      at: 0,
      length: 1,
      volume: 1,
      follow: { shotId: 'shot', time: 1 },
    },
  ];
  return project;
}

it('removes every cut of cleared drafts and leaves attached subtitles at their film time', () => {
  let project = scene();
  const { result } = renderHook(() =>
    useStoryboard({
      project,
      projectRef: { current: project },
      config: defaults('ark'),
      update: recipe => {
        project = produce(project, recipe);
      },
      workflow: { running: false } as Parameters<typeof useStoryboard>[0]['workflow'],
      busy: false,
      toast: vi.fn(),
      needSettings: vi.fn(),
      addToSequence: vi.fn(),
      importFiles: vi.fn(),
    }),
  );
  render(result.current.bar);
  fireEvent.click(screen.getByRole('button', { name: '撤销拆分' }));
  expect(project.cards.map(item => item.id)).toEqual(['picture', 'next', 'voice']);
  expect(project.cards[1].referenceIds).toBeUndefined();
  expect(project.cards[1].linkNames).toBeUndefined();
  expect(project.sequence.map(item => item.id)).toEqual(['intro']);
  expect(project.selected).toBeNull();
  expect(project.consistency?.references).toEqual(['picture']);
  expect(project.subtitles?.[0].follow).toBeUndefined();
  expect(project.subtitles?.[0].at).toBe(3);
  expect(project.sounds?.[0].follow).toBeUndefined();
  expect(project.sounds?.[0].at).toBe(3);
});

it('carries the cut and editable links through a failed frame and a successful retry', () => {
  const before = scene();
  const failed = failedImageCard('雨', 'failed', defaults('ark'), { x: 0, y: 0 });
  const attempt = produce(before, draft => placeImageCard(draft, failed, 'frame'));
  expect(attempt.sequence[1].cardId).toBe(failed.id);
  const next = produce(attempt, draft =>
    placeImageCard(draft, { ...drawing, id: 'result' }, failed.id),
  );
  const restored = restoreProject(serializeProject(next));
  expect(filmPlan(restored).shots.map(shot => shot.card.id)).toEqual([
    'picture',
    'result',
    'result',
  ]);
  expect(restored.sequence).toEqual(
    before.sequence.map(shot => (shot.cardId === 'frame' ? { ...shot, cardId: 'result' } : shot)),
  );
  expect(restored.subtitles).toEqual(before.subtitles);
  expect(restored.sounds).toEqual(before.sounds);
  expect(restored.consistency?.references).toEqual(['picture', 'result']);
  expect(restored.cards.find(card => card.id === 'next')).toMatchObject({
    referenceIds: ['result'],
    linkNames: { result: '空镜' },
  });
  expect(restored.cards.find(card => card.id === 'result')?.role).toBe('scene');
  expect(before.sequence[1].cardId).toBe('frame');
});
