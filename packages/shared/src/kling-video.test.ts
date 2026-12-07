import { expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import { videoPrice } from './pricing.ts';

const config = {
  provider: 'kling' as const,
  baseUrl: 'https://api-beijing.klingai.com',
  key: 'test-key',
  transport: 'direct' as const,
  imageModel: '',
  videoModel: 'kling-2.6',
  imageSize: '',
  duration: 5,
  videoRatio: '9:16',
  resolution: '720p',
};

it('makes a 可灵 video from a first frame, sent without its data: prefix', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { id: '8936', status: 'submitted' } }))
    .mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: [
          {
            id: '8936',
            status: 'succeeded',
            outputs: [{ type: 'video', url: 'https://cdn.test/v.mp4' }],
          },
        ],
      }),
    );
  const client = createClient(config, { fetchImpl });
  const task = await client.submitVideo({
    prompt: '雨夜',
    reference: 'data:image/png;base64,AAAA',
  });
  expect(task).toMatchObject({ id: '8936', status: 'queued' });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe('https://api-beijing.klingai.com/image-to-video/kling-2.6');
  expect(init.headers.Authorization).toBe('Bearer test-key');
  expect(JSON.parse(init.body)).toEqual({
    contents: [
      { type: 'prompt', text: '雨夜' },
      { type: 'first_frame', url: 'AAAA' },
    ],
    settings: { resolution: '720p', duration: 5 },
    options: { watermark_info: { enabled: false } },
  });
  const done = await client.getVideo({ id: '8936' });
  expect(fetchImpl.mock.calls[1][0]).toBe('https://api-beijing.klingai.com/tasks?task_ids=8936');
  expect(done).toMatchObject({ id: '8936', status: 'succeeded', src: 'https://cdn.test/v.mp4' });
  expect(
    videoPrice({ provider: 'kling', model: 'kling-2.6', resolution: '720p', seconds: 5 }),
  ).toBe(1.5);
});

it('makes a 可灵 video from words alone, and says why a task failed', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { id: '9', status: 'submitted' } }))
    .mockResolvedValueOnce(
      Response.json({ code: 0, data: [{ id: '9', status: 'failed', message: '内容不合规' }] }),
    );
  const client = createClient({ ...config, duration: 10, resolution: '1080p' }, { fetchImpl });
  await client.submitVideo({ prompt: '雨夜' });
  expect(fetchImpl.mock.calls[0][0]).toBe(
    'https://api-beijing.klingai.com/text-to-video/kling-2.6',
  );
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body).settings).toEqual({
    resolution: '1080p',
    duration: 10,
    aspect_ratio: '9:16',
  });
  expect(await client.getVideo({ id: '9' })).toMatchObject({
    status: 'failed',
    error: '内容不合规',
  });
});
