import { expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import { videoPrice } from './pricing.ts';

const config = {
  provider: 'vidu' as const,
  baseUrl: 'https://api.vidu.cn/ent/v2',
  key: 'test-key',
  transport: 'direct' as const,
  imageModel: '',
  videoModel: 'viduq3-turbo',
  imageSize: '',
  duration: 5,
  videoRatio: '9:16',
  resolution: '720p',
};

it('makes a Vidu video from a first frame, with its Token key', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task_id: '8936', state: 'created' }))
    .mockResolvedValueOnce(
      Response.json({
        id: '8936',
        state: 'success',
        err_code: '',
        creations: [{ id: 'c1', url: 'https://cdn.test/v.mp4' }],
      }),
    );
  const client = createClient(config, { fetchImpl });
  const task = await client.submitVideo({
    prompt: '雨夜',
    reference: 'data:image/png;base64,AAAA',
  });
  expect(task).toMatchObject({ id: '8936', status: 'queued' });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe('https://api.vidu.cn/ent/v2/img2video');
  expect(init.headers.Authorization).toBe('Token test-key');
  expect(JSON.parse(init.body)).toEqual({
    model: 'viduq3-turbo',
    images: ['data:image/png;base64,AAAA'],
    prompt: '雨夜',
    duration: 5,
    resolution: '720p',
    audio: false,
    watermark: false,
  });
  const done = await client.getVideo({ id: '8936' });
  expect(fetchImpl.mock.calls[1][0]).toBe('https://api.vidu.cn/ent/v2/tasks/8936/creations');
  expect(done).toMatchObject({ id: '8936', status: 'succeeded', src: 'https://cdn.test/v.mp4' });
  expect(
    videoPrice({ provider: 'vidu', model: 'viduq3-turbo', resolution: '720p', seconds: 8 }),
  ).toBe(3);
});

it('makes a Vidu video from words alone, and says why a task failed', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task_id: '9', state: 'queueing' }))
    .mockResolvedValueOnce(
      Response.json({ id: '9', state: 'failed', err_code: 'CreditInsufficient', creations: [] }),
    );
  const client = createClient({ ...config, duration: 10, resolution: '1080p' }, { fetchImpl });
  await client.submitVideo({ prompt: '雨夜' });
  expect(fetchImpl.mock.calls[0][0]).toBe('https://api.vidu.cn/ent/v2/text2video');
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({
    duration: 10,
    resolution: '1080p',
    aspect_ratio: '9:16',
  });
  expect(await client.getVideo({ id: '9' })).toMatchObject({
    status: 'failed',
    error: 'CreditInsufficient',
  });
});
