import { expect, it, vi } from 'vitest';
import type { AIConfig, ProjectState } from '../../types';
import { planEdit } from './edit-assistant';

vi.mock('../director/director-brain', async importOriginal => ({
  ...(await importOriginal<object>()),
  askDirector: vi.fn(async () =>
    JSON.stringify({
      reply: '去掉第 2 镜，第 1 镜剪到 3 秒',
      operations: [
        { op: 'remove_shots', shotIds: ['b'] },
        { op: 'trim_shot', shotId: 'a', seconds: 3 },
      ],
    }),
  ),
}));

const card = (id: string) => ({ id, x: 0, y: 0, name: id, src: id, kind: 'image' as const });
const project = {
  cards: [card('1'), card('2')],
  sequence: [
    { id: 'a', cardId: '1', duration: 5 },
    { id: 'b', cardId: '2', duration: 4 },
  ],
} as unknown as ProjectState;

it('turns a sentence into checked edits, listed for the user before taking a shot out', async () => {
  const plan = await planEdit({
    config: { provider: 'ark' } as AIConfig,
    project,
    request: '去掉第二镜',
  });
  expect(plan.lines).toEqual(['移出成片：第 2 镜', '第 1 镜：播 3 秒']);
  expect(project.sequence).toHaveLength(2);
});
