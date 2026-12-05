import { describe, expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import type { DirectorRequest } from './director-chat.ts';

const input: DirectorRequest = {
  model: 'vision-model',
  prompt: 'How do I improve this frame?',
  images: ['data:image/jpeg;base64,YQ=='],
  history: [{ question: 'What can I change?', answer: 'The contrast.' }],
};

describe('director chat transport', () => {
  it.each(['direct', 'proxy'] as const)(
    'sends selected pixels and previous text over %s',
    async transport => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ choices: [{ message: { content: 'Move the subject left.' } }] }),
        );
      const client = createClient(
        { provider: 'openai', transport, key: 'test-key' },
        { fetchImpl },
      );
      expect(await client.directorChat(input)).toBe('Move the subject left.');
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe(
        transport === 'direct' ? 'https://api.openai.com/v1/chat/completions' : '/api/ai',
      );
      const payload = JSON.parse(String(init?.body));
      if (transport === 'proxy')
        expect(payload).toMatchObject({
          path: '/chat/completions',
          method: 'POST',
          provider: 'openai',
        });
      const body = transport === 'proxy' ? payload.body : payload;
      expect(body.messages.map((m: { role: string }) => m.role)).toEqual([
        'system',
        'user',
        'assistant',
        'user',
      ]);
      expect(body.messages.at(-1).content[1].image_url.url).toBe(input.images[0]);
      expect(JSON.stringify(body)).not.toContain('test-key');
    },
  );
  it('rejects non-text responses and invalid images', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [] }));
    const client = createClient({ provider: 'openai', key: 'test-key' }, { fetchImpl });
    await expect(
      client.directorChat({ ...input, images: ['https://example.com/image'] }),
    ).rejects.toThrow('画布图像');
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(client.directorChat(input)).rejects.toThrow('未返回文本');
  });
});
