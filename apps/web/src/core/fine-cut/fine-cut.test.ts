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

it('sends subtitles again when only a same-length line past the opening has changed', () => {
  const project = initialState();
  project.cards = [card('1')];
  project.sequence = [{ id: 'shot', cardId: '1', duration: 12 }];
  project.subtitles = [
    { id: 'first', text: '森林里的夜晚', at: 0, length: 2 },
    { id: 'second', text: '风起了', at: 3, length: 2 },
    { id: 'third', text: '快回家', at: 6, length: 2 },
  ];
  const original = filmSrt(project);
  const initial = filmMaterials(project);
  const present = new Set(initial.map(item => item.id));
  const todo = () => filmMaterials(project).filter(item => !present.has(item.id));
  expect(todo()).toEqual([]);
  project.subtitles[2].text = '天亮了';
  expect(filmSrt(project).length).toBe(original.length);
  expect(filmSrt(project).slice(0, 64)).toBe(original.slice(0, 64));
  expect(todo().map(item => item.name)).toEqual(['字幕']);
  expect(todo()[0].id).not.toContain('森林');
  expect(todo()[0].id).not.toMatch(/[\r\n]/);
  project.subtitles[2].text = '快回家';
  expect(todo()).toEqual([]);
  project.subtitles[2].at = 7;
  expect(todo().map(item => item.name)).toEqual(['字幕']);
});

it('refreshes an ambiguous old subtitle ID once and leaves the original picture in place', async () => {
  const project = initialState();
  project.cards = [card('1')];
  project.sequence = [{ id: 'shot', cardId: '1', duration: 12 }];
  project.subtitles = [{ id: '1', text: '旧工程原有的字幕'.repeat(8), at: 1, length: 6 }];
  const srt = filmSrt(project);
  const present = new Set([
    'frameout:media-1',
    'frameout:subtitles:' + srt.length + ':' + srt.slice(0, 64),
  ]);
  const todo = () => filmMaterials(project).filter(item => !present.has(item.id));
  expect(todo().map(item => item.name)).toEqual(['字幕']);
  const [added] = todo();
  const blob = await added.read();
  expect(blob.type).toBe('application/x-subrip');
  expect(blob.size).toBe(new TextEncoder().encode(srt).length);
  present.add(added.id);
  expect(todo()).toEqual([]);
});
