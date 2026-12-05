import { expect, test } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { cutFromShot, setShotVolume, splitShot, trimShot } from './film-commands';
import { soundAt } from './sound-clips';
import { filmPlan } from './film-plan';

const clip = { id: 'v', x: 0, y: 0, name: 'v', src: 'blob:v', kind: 'video', duration: 6 } as Card;
const project = () =>
  ({
    cards: [clip],
    sequence: [{ id: 's', cardId: 'v', duration: 6 }],
  }) as unknown as ProjectState;

test('splitting keeps the film the same length, the second part starts where the first ends', () => {
  const draft = project();
  trimShot(draft, { id: 's', from: 1, duration: 5 });
  const right = splitShot(draft, { id: 's', at: 2 });
  expect(draft.sequence).toEqual([
    { id: 's', cardId: 'v', duration: 2, from: 1 },
    { id: right, cardId: 'v', duration: 3, from: 3 },
  ]);
});

test('a trim cannot reach past the end of the video, and a bad edit changes nothing', () => {
  const draft = project();
  expect(() => trimShot(draft, { id: 's', from: 2, duration: 5 })).toThrow('超出了素材长度');
  expect(() => splitShot(draft, { id: 's', at: 6 })).toThrow('镜头内部');
  expect(draft.sequence).toEqual(project().sequence);
});

test('the preview and the export play the shot from its start, at its loudness', () => {
  const draft = project();
  trimShot(draft, { id: 's', from: 1.5, duration: 3 });
  setShotVolume(draft, { id: 's', volume: 0 });
  expect(filmPlan(draft).shots).toEqual([
    { shotId: 's', card: clip, duration: 3, from: 1.5, volume: 0, fadeIn: 0, fadeOut: 0 },
  ]);
  // An older project without these fields plays as before.
  expect(filmPlan(project()).shots).toEqual([
    { shotId: 's', card: clip, duration: 6, from: 0, volume: 1, fadeIn: 0, fadeOut: 0 },
  ]);
});

test('cutting a still stretch out of a shot keeps tied sounds on their picture', () => {
  const draft = project();
  draft.sounds = [
    {
      id: 'hiss',
      cardId: 'v',
      from: 0,
      length: 1,
      at: 0,
      mode: 'replace',
      volume: 1,
      follow: { shotId: 's', time: 4.5 },
    },
  ];
  // Seconds 1.5–3 of the shot stand still; the hiss is at second 4.5 of the video.
  cutFromShot(draft, { id: 's', start: 1.5, end: 3 });
  expect(draft.sequence.map(shot => [shot.duration, shot.from ?? 0])).toEqual([
    [1.5, 0],
    [3, 3],
  ]);
  // The second part starts at film 1.5 s showing video second 3: the hiss is at film 3 s.
  expect(soundAt(draft.sounds![0], draft.sequence)).toBe(3);
});

test('a shot may hold its last frame past the video only when asked to', () => {
  const draft = project();
  expect(() => trimShot(draft, { id: 's', duration: 7 })).toThrow('超出了素材长度');
  trimShot(draft, { id: 's', duration: 7, hold: true });
  expect(draft.sequence[0].duration).toBe(7);
});
