import { expect, it } from 'vitest';
import { initialState } from '../project/project';
import type { Card, ProjectState } from '../../types';
import { filmMaterials, filmSrt } from './film-materials';

const card = (id: string, kind: Card['kind'] = 'video'): Card =>
  ({ id, x: 0, y: 0, name: `镜头 ${id}`, src: 'blob:x', kind, mediaId: `media-${id}` }) as Card;

it('hands the editor the film’s clips in shot order, its music and its subtitles as SRT', () => {
  const project: ProjectState = {
    ...initialState(),
    cards: [card('2'), card('1'), card('m', 'audio')],
    sequence: [
      { id: 's1', cardId: '1', duration: 5 },
      { id: 's2', cardId: '2', duration: 8 },
      // The same clip twice in the film is uploaded once.
      { id: 's3', cardId: '1', duration: 5 },
    ],
    music: { cardId: 'm', volume: 0.6, from: 0 } as ProjectState['music'],
    subtitles: [
      { id: 't', text: '周叔，他们来了！', at: 0, length: 2, follow: { shotId: 's2', time: 0.3 } },
    ],
  };
  expect(filmMaterials(project).map(item => [item.id, item.name])).toEqual([
    ['frameout:media-1', '01 镜头 1'],
    ['frameout:media-2', '02 镜头 2'],
    ['frameout:media-m', '背景音乐'],
    [expect.stringMatching(/^frameout:subtitles:/), '字幕'],
  ]);
  expect(filmSrt(project)).toBe('1\n00:00:05,300 --> 00:00:07,300\n周叔，他们来了！\n');
});
