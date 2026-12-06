import { expect, it } from 'vitest';
import { initialState } from '../project/project';
import { addLineSubtitles } from '../storyboard/shot-subtitles';
import type { Card, ProjectState } from '../../types';
import type { WorldLibrary } from '../world/world-library';
import { linesToDub, NARRATOR, placeLine, startingVoices } from './line-dub';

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

it('reads each line in its speaker’s kept voice, under its shot, once', () => {
  const project: ProjectState = {
    ...initialState(),
    world: { id: 'w', cast: [] },
    cards: [
      shot('p1', '小林：周叔，他们来了！'),
      shot('p2', '那一夜，谁也没睡。'),
      shot('p3', '小林：快走！'),
      video('v1', 'p1'),
      video('v2', 'p2'),
      video('v3', 'p3'),
      { id: 'a1', x: 0, y: 0, name: 'a1', src: 'a', kind: 'audio', duration: 9 } as Card,
    ],
    sequence: [
      { id: 's1', cardId: 'v1', duration: 5 },
      { id: 's2', cardId: 'v2', duration: 5 },
      { id: 's3', cardId: 'v3', duration: 5 },
    ],
  };
  const library: WorldLibrary = {
    worlds: [{ id: 'w', name: 'w', setting: '', createdAt: 0 }],
    assets: [
      {
        id: 'lin',
        worldId: 'w',
        kind: 'character',
        name: '小林',
        aliases: [],
        description: '',
        looks: [],
        voice: 'zh_female_vv_uranus_bigtts',
        createdAt: 0,
      },
    ],
  };
  const lines = linesToDub(project);
  expect(lines.map(item => item.speaker)).toEqual(['小林', NARRATOR, '小林']);
  const voices = startingVoices(['小林', NARRATOR], project, library);
  expect(voices['小林']).toBe('zh_female_vv_uranus_bigtts');
  expect(voices[NARRATOR]).not.toBe(voices['小林']);

  addLineSubtitles(project);
  placeLine(project, 'a1', 9, 's2');
  // Cut to what is left of its shot, in place of the video's sound, its subtitle lined up.
  const clip = project.sounds!.find(item => item.line)!;
  expect(clip).toMatchObject({ at: 5.3, length: 4.7, mode: 'replace', follow: { shotId: 's2' } });
  expect(project.subtitles!.find(item => item.follow?.shotId === 's2')).toMatchObject({
    at: 5.3,
    length: 4.7,
  });
  expect(linesToDub(project).map(item => item.shot.id)).toEqual(['s1', 's3']);
});
