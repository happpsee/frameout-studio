// 导演改写: the director rewrites a rough idea into a precise prompt. The rules are the
// frameout-prompt skill's own file, so Claude and the canvas write prompts the same way.
import type { AIConfig } from '../../types';
import { askDirector, replyJson } from '../director/director-brain';
import { directorDirections } from '../storyboard/shot-directions';
import type { StoryboardShot } from '../storyboard/shot-cards';
import rules from '../../../../../plugins/frameout/skills/frameout-prompt/rules.md?raw';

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
  /** The world and the cast members the idea names, whose sheets and notes go with it. */
  cast?: string;
  /** The shot this is, when the AI broke a script into it. */
  shot?: StoryboardShot;
  /** Why the last try failed, for a card whose generation failed. */
  failure?: string;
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
    input.cast &&
      `世界观（发送时会自动带上出场人物的设定图和设定：人名原样保留，外貌不用重写）：\n${input.cast}`,
    input.shot &&
      !input.shot.manual &&
      `这是分镜里的一个镜头：${[input.shot.framing, input.shot.motion, `${input.shot.seconds} 秒`]
        .filter(Boolean)
        .join(
          '，',
        )}${input.shot.dialogue ? `；台词：${input.shot.dialogue}${video ? '（按规则写进视频）' : '（图片里不要写台词）'}` : ''}`,
    input.shot && !input.shot.manual && directorDirections(input.shot, input.target),
    input.failure &&
      `上次生成失败了：${input.failure}。改写时避开这个原因，比如被审核拦下就换成不会被拦的说法，并在说明里提一句。`,
    input.previous && `上一版（用户想换一种写法，仍按规则来）：${input.previous}`,
  ].filter(Boolean);
  return { system: rules, prompt: facts.join('\n') };
}

/** The model's reply, which should be one JSON object but may come wrapped in a code fence. */
export function readOptimized(content: string): Optimized {
  const { prompt, changes, added } = replyJson(content) ?? {};
  const strings = (list: unknown, most: number) =>
    Array.isArray(list)
      ? list.filter((item): item is string => typeof item === 'string').slice(0, most)
      : [];
  if (typeof prompt !== 'string' || !prompt.trim())
    throw new Error('导演的回复格式不对，请再试一次');
  return {
    prompt: prompt.trim(),
    changes: strings(changes, 3),
    added: strings(added, 8).filter(phrase => prompt.includes(phrase)),
  };
}

export async function optimizePrompt(
  config: AIConfig,
  model: string,
  input: OptimizeInput,
  signal?: AbortSignal,
): Promise<Optimized> {
  const { system, prompt } = optimizeMessages(input);
  return readOptimized(await askDirector({ config, model, system, prompt, signal }));
}
