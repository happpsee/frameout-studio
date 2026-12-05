import { expect, test } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { soundAt } from './sound-clips';
import { draftSubtitles, promptLines } from './subtitles';

test('only what a character says becomes a line; sound effects in 「」 do not', () => {
  const prompt = [
    '画面里是「猫咪变装」自助机。',
    '0-2秒：画外女顾客开心地说：「给我们家丑橘来个公主造型！」手把硬币投进去，「叮」的一声。',
    '声音：女顾客只说「诶？」这一个字。',
  ].join('\n');
  expect(promptLines(prompt).map(line => [line.text, line.time])).toEqual([
    ['给我们家丑橘来个公主造型！', 0.2],
  ]);
});

test('draft subtitles sit under the shot that says them, and leave out lines trimmed away', () => {
  const card = (id: string, prompt: string) =>
    ({ id, x: 0, y: 0, name: id, src: '', kind: 'video', duration: 6, prompt }) as Card;
  const project = {
    cards: [
      card('a', '0-2秒：她说：「第一句」'),
      card('b', '0-2秒：他说：「剪掉的」\n4-6秒：他说：「留下的」'),
    ],
    sequence: [
      { id: 's1', cardId: 'a', duration: 6 },
      // Shot b shows its video from second 3: the first line is gone.
      { id: 's2', cardId: 'b', duration: 3, from: 3 },
    ],
  } as unknown as ProjectState;
  const drafts = draftSubtitles(project);
  expect(drafts.map(item => [item.text, soundAt(item, project.sequence)])).toEqual([
    ['第一句', 0.2],
    ['留下的', 7.2],
  ]);
});
