import { expect, it } from 'vitest';
import { initialState } from '../project/project';
import type { Card, ProjectState } from '../../types';
import { addLineSubtitles, spokenLine } from './shot-subtitles';

it('puts each storyboard line under its shot in the film, once, without who says it', () => {
  expect(spokenLine('老周：“东西带来了？”')).toBe('东西带来了？');
  const shot = (id: string, dialogue: string): Card => ({
    id,
    x: 0,
    y: 0,
    name: id,
    src: 'a',
    kind: 'image',
    storyboard: { seconds: 5, framing: '', motion: '', dialogue },
  });
  const video = (id: string, sourceId: string): Card =>
    ({ id, x: 0, y: 0, name: id, src: 'v', kind: 'video', sourceId }) as Card;
  const project: ProjectState = {
    ...initialState(),
    cards: [
      shot('p1', ''),
      shot('p2', '小林：周叔，他们来了！'),
      video('v1', 'p1'),
      video('v2', 'p2'),
    ],
    sequence: [
      { id: 's1', cardId: 'v1', duration: 5 },
      { id: 's2', cardId: 'v2', duration: 8 },
    ],
  };
  expect(addLineSubtitles(project)).toBe(1);
  expect(project.subtitles).toEqual([
    expect.objectContaining({
      text: '周叔，他们来了！',
      at: 5.3,
      follow: { shotId: 's2', time: 0.3 },
    }),
  ]);
  expect(addLineSubtitles(project)).toBe(0);
});
