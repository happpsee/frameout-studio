// Rewrites a rough idea into a precise prompt with the Ark chat model, through the local server's
// relay. The rules are the frameout-prompt skill's own file, so Claude and the canvas share them.
import { RELAY_PATH, type AIConfig, type RelayEnvelope } from '@frameout/shared';
import rules from '../../../../../plugins/frameout/skills/frameout-prompt/rules.md?raw';

/** Fast and cheap; must be enabled in the user's Ark account like the image and video models. */
export const CHAT_MODEL = 'doubao-seed-2-1-lite-260915';

export interface OptimizeInput {
  idea: string;
  target: 'image' | 'video';
  /** The reference images, in the order sent: "@name" when the box can mention them, and what each is. */
  references: { name?: string; about: string }[];
  /** Video only. */
  firstFrame?: boolean;
  duration?: number;
  ratio?: string;
  /** Words from linked notes, which go before the prompt when it is sent. */
  notes?: string;
  /** The last suggestion, when the user asked for another. */
  previous?: string;
}

export interface Optimized {
  prompt: string;
  changes: string[];
  /** Phrases of `prompt` the rewrite added, for highlighting. */
  added: string[];
}

export function optimizeMessages(input: OptimizeInput) {
  const video = input.target === 'video';
  const facts = [
    `目标：${video ? 'Seedance 视频' : 'Seedream 生图'}`,
    video && `首帧：${input.firstFrame ? '有，提示词只写接下来的动作和运镜' : '没有'}`,
    video && input.duration && `时长：${input.duration} 秒`,
    input.ratio && `比例：${input.ratio}`,
    input.references.length
      ? `参考图：${input.references
          .map(
            (item, index) => `${item.name ? `@${item.name}` : `图${index + 1}`}（${item.about}）`,
          )
          .join('、')}`
      : '参考图：没有',
    input.notes && `连进来的文本（发送时自动放在提示词前面，不要重复写）：${input.notes}`,
    `想法：${input.idea}`,
    input.previous && `上一版（用户想换一种写法，仍按规则来）：${input.previous}`,
  ].filter(Boolean);
  return [
    { role: 'system', content: rules },
    { role: 'user', content: facts.join('\n') },
  ];
}

/** The model's reply, which should be one JSON object but may come wrapped in a code fence. */
export function readOptimized(content: string): Optimized {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  let value: unknown = null;
  try {
    value = JSON.parse(content.slice(start, end + 1));
  } catch {
    // Reported below like any other unusable reply.
  }
  const { prompt, changes, added } = (value ?? {}) as Record<string, unknown>;
  const strings = (list: unknown, most: number) =>
    Array.isArray(list)
      ? list.filter((item): item is string => typeof item === 'string').slice(0, most)
      : [];
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('优化结果格式不对，请再试一次');
  return {
    prompt: prompt.trim(),
    changes: strings(changes, 3),
    added: strings(added, 8).filter(phrase => prompt.includes(phrase)),
  };
}

export async function optimizePrompt(
  config: AIConfig,
  input: OptimizeInput,
  signal?: AbortSignal,
): Promise<Optimized> {
  if (config.provider !== 'ark') throw new Error('优化提示词要用火山方舟的 Key，请在设置里切换');
  if (!config.key) throw new Error('先连接火山方舟，再优化提示词');
  const envelope: RelayEnvelope = {
    provider: 'ark',
    baseUrl: config.baseUrl,
    apiKey: config.key,
    path: '/chat/completions',
    method: 'POST',
    // Deep thinking is slow and costs more; rewriting a prompt does not need it.
    body: { model: CHAT_MODEL, messages: optimizeMessages(input), thinking: { type: 'disabled' } },
  };
  const response = await fetch(RELAY_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
    credentials: 'omit',
    signal,
  });
  const reply = (await response.json().catch(() => null)) as {
    error?: { message?: string };
    choices?: { message?: { content?: unknown } }[];
  } | null;
  if (!response.ok) throw new Error(reply?.error?.message || '优化服务没有响应，请稍后再试');
  const content = reply?.choices?.[0]?.message?.content;
  return readOptimized(typeof content === 'string' ? content : '');
}
