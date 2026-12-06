import { expect, it, vi } from 'vitest';
import type { AIConfig, Card } from '../../types';
import { shotsForVideo, videoPlan, writeVideoPrompts } from './shot-videos';

const askDirector = vi.hoisted(() => vi.fn());
vi.mock('../director/director-brain', async importOriginal => ({
  ...(await importOriginal<typeof import('../director/director-brain')>()),
  askDirector,
}));

const shot = (id: string, x: number, seconds: number, extra: Partial<Card> = {}): Card => ({
  id,
  x,
  y: 0,
  name: `镜头 ${id}`,
  src: 'a',
  kind: 'image',
  prompt: `画面 ${id}`,
  storyboard: { seconds, framing: '中景', motion: '推进', dialogue: id === '2' ? '老周：走' : '' },
  ...extra,
});

it('turns made shot pictures into a plan of videos, each from its picture and as long as its shot', async () => {
  const cards = [
    shot('2', 400, 7),
    shot('1', 0, 4),
    shot('3', 800, 5, { label: '待生成' }),
    shot('4', 1200, 5),
    { id: 'v4', x: 0, y: 300, name: 'v', src: 'v', kind: 'video', sourceId: '4' } as Card,
    // A refused try leaves its shot open for another.
    {
      id: 'v2',
      x: 0,
      y: 300,
      name: 'v',
      src: 'v',
      kind: 'image',
      sourceId: '2',
      job: { id: '', provider: 'ark', status: 'rejected' },
    } as Card,
  ];
  const shots = shotsForVideo(cards);
  // Not the one still waiting for its picture, nor the one that has its video.
  expect(shots.map(card => card.id)).toEqual(['1', '2']);
  askDirector.mockResolvedValue('```json\n{"videos":[{"n":2,"prompt":"老周转身离开"}]}\n```');
  const config = { provider: 'ark', key: 'k', baseUrl: '' } as AIConfig;
  const prompts = await writeVideoPrompts({
    config,
    model: 'm',
    shots,
    world: undefined,
    library: null,
  });
  // The director is told each shot's length and line; a shot it skipped gets a plain prompt.
  expect(askDirector.mock.calls[0][0].prompt).toContain(
    '（中景，推进，7 秒）首帧画面：画面 2；台词：老周：走',
  );
  expect(prompts).toEqual(['推进。画面中的人物自然地动起来。', '老周转身离开']);
  const plan = videoPlan(shots, prompts, config);
  expect(
    plan.steps.map(step => [
      step.mode,
      step.inputs?.[0].id,
      step.inputs?.[0].role,
      step.config?.duration,
    ]),
    // Ark makes 5, 8, 10 or 12 seconds: the nearest to each shot.
  ).toEqual([
    ['video', '1', 'firstFrame', 5],
    ['video', '2', 'firstFrame', 8],
  ]);
});
