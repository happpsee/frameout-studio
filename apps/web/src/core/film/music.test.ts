import { expect, test } from 'vitest';
import type { Card, FilmMusic } from '../../types';
import { musicClips } from './music';

const song = { id: 'm', x: 0, y: 0, name: 'm', src: '', kind: 'audio', duration: 10 } as Card;
const music: FilmMusic = {
  cardId: 'm',
  volume: 0.3,
  from: 0,
  fadeIn: 0,
  fadeOut: 1,
  align: 'start',
};
const spans = (clips: ReturnType<typeof musicClips>) => clips.map(c => [c.at, c.length, c.from]);

test('music shorter than the film repeats and is cut at the end, fading out there', () => {
  const clips = musicClips(music, song, 25);
  expect(spans(clips)).toEqual([
    [0, 10, 0],
    [10, 10, 0],
    [20, 5, 0],
  ]);
  expect(clips.at(-1)!.fadeOut).toBe(1);
});

test('aligned to the end, the music finishes with the film; the first piece takes its tail', () => {
  expect(spans(musicClips({ ...music, align: 'end' }, song, 25))).toEqual([
    [0, 5, 5],
    [5, 10, 0],
    [15, 10, 0],
  ]);
});

test('music can come in after the opening: nothing plays before it', () => {
  expect(spans(musicClips({ ...music, at: 1.5 }, song, 21.5))).toEqual([
    [1.5, 10, 0],
    [11.5, 10, 0],
  ]);
});
