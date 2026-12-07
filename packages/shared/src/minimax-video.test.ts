import { expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import { videoPrice } from './pricing.ts';

const config = {
  provider: 'minimax' as const,
  baseUrl: 'https://api.minimax.cn',
  key: 'test-key',
  transport: 'direct' as const,
  imageModel: '',
  videoModel: 'MiniMax-H3-Highspeed',
  imageSize: '',
  duration: 6,
  videoRatio: '9:16',
  resolution: '768p',
};

it('makes a 海螺 video from a first frame, then reads the finished URL', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task_id: '4240' }))
    .mockResolvedValueOnce(
      Response.json({
        task: {
          id: '4240',
          model: 'MiniMax-H3-Highspeed',
          status: 'succeeded',
          content: { url: 'https://cdn.test/v.mp4' },
        },
      }),
    );
  const client = createClient(config, { fetchImpl });
  const task = await client.submitVideo({
    prompt: '雨夜',
    reference: 'data:image/png;base64,AAAA',
  });
  expect(task).toMatchObject({ id: '4240', status: 'queued' });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe('https://api.minimax.cn/v2/video_generation');
  expect(JSON.parse(init.body)).toEqual({
    model: 'MiniMax-H3-Highspeed',
    content: [
      { type: 'text', text: '雨夜' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,AAAA' },
        role: 'first_frame',
      },
    ],
    resolution: '768P',
    duration: 6,
    ratio: 'adaptive',
    aigc_watermark: false,
  });
  const done = await client.getVideo({ id: '4240' });
  expect(fetchImpl.mock.calls[1][0]).toBe('https://api.minimax.cn/v2/query/video_generation/4240');
  expect(done).toMatchObject({ id: '4240', status: 'succeeded', src: 'https://cdn.test/v.mp4' });
  expect(
    videoPrice({
      provider: 'minimax',
      model: 'MiniMax-H3-Highspeed',
      resolution: '768p',
      seconds: 5,
    }),
  ).toBe(2);
});

it('makes a 海螺 video from words alone, and says why a task failed', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task_id: '9' }))
    .mockResolvedValueOnce(
      Response.json({
        task: { id: '9', status: 'failed', error: { code: '1000', message: '生成超时' } },
      }),
    );
  const client = createClient({ ...config, resolution: '480p' }, { fetchImpl });
  await client.submitVideo({ prompt: '雨夜' });
  const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
  expect(body).toMatchObject({ resolution: '480P', ratio: '9:16' });
  expect(body.content).toEqual([{ type: 'text', text: '雨夜' }]);
  expect(await client.getVideo({ id: '9' })).toMatchObject({
    status: 'failed',
    error: '生成超时',
  });
});
