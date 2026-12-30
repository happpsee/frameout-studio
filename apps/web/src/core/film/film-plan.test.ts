import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { initialState, preferenceOnly } from '../project/project';
import { filmPlan } from './film-plan';
import { MUSIC_DEFAULTS } from './music';
import { useFilm } from './useFilm';

afterEach(cleanup);

function projectWithGap(): ProjectState {
  const video: Card = { id: 'port', kind: 'video', name: '港口', x: 0, y: 0, src: 'blob:port' };
  const cues = [
    { id: 'lost', at: 2, follow: { shotId: 'train', time: 0.5 } },
    { id: 'return', at: 6, follow: { shotId: 'back', time: 1.75 } },
    { id: 'free', at: 3.25 },
  ];
  return {
    ...initialState(),
    cards: [
      video,
      { ...video, id: 'missing', missingMedia: true },
      { ...video, id: 'voice', kind: 'audio', duration: 10 },
      { ...video, id: 'music', kind: 'audio', duration: 10 },
    ],
    sequence: [
      { id: 'open', cardId: 'port', duration: 1.5 },
      { id: 'train', cardId: 'missing', duration: 4 },
      { id: 'back', cardId: 'port', from: 1.25, duration: 3 },
    ],
    subtitles: cues.map(cue => ({ ...cue, text: cue.id, length: 1 })),
    sounds: cues.map(cue => ({
      ...cue,
      cardId: 'voice',
      from: 0,
      length: 1,
      mode: 'replace',
      volume: 1,
    })),
    music: { ...MUSIC_DEFAULTS, cardId: 'music', align: 'end' },
  };
}

test.each(['missing', 'paused'])('keeps tied sound and text with the playable cuts (%s)', gap => {
  const project = projectWithGap();
  const source = project.cards[1];
  if (gap === 'paused') {
    source.missingMedia = false;
    source.job = {
      id: 'job',
      provider: 'ark',
      status: 'paused',
      prompt: '',
      config: preferenceOnly({}),
    };
  }
  const original = structuredClone(project);
  const plan = filmPlan(project);
  expect(plan.skipped).toBe(1);
  expect(plan.shots.map(shot => shot.shotId)).toEqual(['open', 'back']);
  expect(plan.subtitles).toEqual([
    { text: 'return', at: 2, length: 1 },
    { text: 'free', at: 3.25, length: 1 },
  ]);
  expect(plan.sounds.map(({ clip }) => clip)).toMatchObject([
    { id: 'return', at: 2 },
    { id: 'free', at: 3.25 },
    { cardId: 'music', at: 0, from: 5.5, length: 4.5 },
  ]);
  expect(project).toEqual(original);
  // Once the media is available, the original timeline and all its cues play again.
  source.missingMedia = false;
  delete source.job;
  const full = filmPlan(project);
  expect(full.skipped).toBe(0);
  expect(full.subtitles.map(s => s.at)).toEqual([2, 6, 3.25]);
  expect(full.sounds.map(({ clip }) => clip.at)).toEqual([2, 6, 3.25, 0]);
});

test('preview maps the timeline playhead onto the same shortened film that is exported', () => {
  const project = projectWithGap();
  const { result } = renderHook(() =>
    useFilm({
      project,
      projectRef: { current: project },
      update: vi.fn(),
      toast: vi.fn(),
    }),
  );
  act(() => result.current.openExport());
  for (const [at, start] of [
    [1, 1],
    [3, 1.5],
    [5.5, 1.5],
    [6, 2],
  ]) {
    act(() => result.current.openPreview(undefined, at));
    const preview = result.current.preview!;
    expect(preview.start).toBe(start);
    expect(result.current.exporting).toEqual({
      items: preview.items,
      subtitles: preview.subtitles,
      sounds: preview.sounds,
      skipped: 1,
    });
  }
});
