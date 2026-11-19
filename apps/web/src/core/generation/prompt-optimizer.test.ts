import { expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { RELAY_PATH, type AIConfig } from '@frameout/shared';
import { CHAT_MODEL, optimizePrompt, readOptimized } from './prompt-optimizer';

// Tests run from apps/web.
const RULES = '../../plugins/frameout/skills/frameout-prompt/rules.md';
const config = {
  provider: 'ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  key: 'test-only-key',
} as AIConfig;

test('asks the Ark chat model through the relay, with the skill rules as the system prompt', async () => {
  const reply = {
    choices: [{ message: { content: '{"prompt":"镜头缓慢推近","changes":["加了运镜"]}' } }],
  };
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(reply));
  const result = await optimizePrompt(config, {
    idea: '@小橘 在窗边',
    target: 'video',
    references: [{ name: '小橘', about: '图片卡片“小橘”' }],
    firstFrame: true,
  });
  expect(result).toEqual({ prompt: '镜头缓慢推近', changes: ['加了运镜'], added: [] });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(RELAY_PATH);
  const envelope = JSON.parse(String(init?.body));
  expect(envelope).toMatchObject({ provider: 'ark', path: '/chat/completions', method: 'POST' });
  expect(envelope.body.model).toBe(CHAT_MODEL);
  expect(envelope.body.thinking).toEqual({ type: 'disabled' });
  expect(envelope.body.messages[0]).toEqual({
    role: 'system',
    content: readFileSync(RULES, 'utf8'),
  });
  expect(envelope.body.messages[1].content).toContain('@小橘');
});

test('reads a reply wrapped in a code fence, and rejects one without a prompt', () => {
  expect(readOptimized('```json\n{"prompt":" 一只猫 ","changes":["a","b","c","d"]}\n```')).toEqual({
    prompt: '一只猫',
    changes: ['a', 'b', 'c'],
    added: [],
  });
  expect(() => readOptimized('好的，以下是优化后的提示词')).toThrow('格式不对');
});
