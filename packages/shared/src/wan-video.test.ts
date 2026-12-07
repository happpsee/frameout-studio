import { expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import { videoPrice } from './pricing.ts';

it('makes a 万相 video from a first frame: async task, then the finished URL', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ output: { task_id: 'wan-1', task_status: 'PENDING' }, request_id: 'r' }),
    )
    .mockResolvedValueOnce(
      Response.json({
        output: { task_id: 'wan-1', task_status: 'SUCCEEDED', video_url: 'https://oss.test/v.mp4' },
      }),
    );
  const client = createClient(
    {
      provider: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      key: 'test-key',
      transport: 'direct',
      imageModel: '',
      videoModel: '',
      imageSize: '',
      duration: 5,
      videoRatio: '16:9',
      resolution: '720p',
    },
    { fetchImpl },
  );
  const task = await client.submitVideo({
    prompt: '雨夜',
    reference: 'data:image/png;base64,AAAA',
  });
  expect(task).toMatchObject({ id: 'wan-1', status: 'queued' });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe(
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis',
  );
  expect(init.headers['X-DashScope-Async']).toBe('enable');
  expect(JSON.parse(init.body)).toMatchObject({
    model: 'wan2.6-i2v-flash',
    input: { prompt: '雨夜', img_url: 'data:image/png;base64,AAAA' },
    parameters: { resolution: '720P', duration: 5, prompt_extend: false, watermark: false },
  });
  const done = await client.getVideo({ id: 'wan-1' });
  expect(fetchImpl.mock.calls[1][0]).toBe('https://dashscope.aliyuncs.com/api/v1/tasks/wan-1');
  expect(done).toMatchObject({ status: 'succeeded', src: 'https://oss.test/v.mp4' });
  expect(videoPrice({ provider: 'dashscope', resolution: '720P', seconds: 5 })).toBe(1.5);
});

it('makes a 万相 video from words alone, and reads a failed task', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ output: { task_id: 'wan-2', task_status: 'PENDING' } }))
    .mockResolvedValueOnce(
      Response.json({
        output: { task_id: 'wan-2', task_status: 'UNKNOWN', code: 'Timeout', message: '超时' },
      }),
    );
  const client = createClient(
    {
      provider: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      key: 'test-key',
      transport: 'direct',
      imageModel: '',
      videoModel: 'wan2.6-i2v-flash',
      imageSize: '',
      duration: 20,
      videoRatio: '9:16',
      resolution: '1080p',
    },
    { fetchImpl },
  );
  await client.submitVideo({ prompt: '雨夜' });
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
    model: 'wan2.6-t2v',
    input: { prompt: '雨夜' },
    parameters: { size: '1080*1920', duration: 15, prompt_extend: false, watermark: false },
  });
  expect(await client.getVideo({ id: 'wan-2' })).toMatchObject({ status: 'failed', error: '超时' });
});
