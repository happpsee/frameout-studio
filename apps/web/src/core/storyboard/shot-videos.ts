import { frameLine } from './input-versions';
// 变成视频: once a storyboard's pictures are made, the director writes each shot's video in one
// go (its camera move, what happens from the first frame, its line of dialogue, its length) and
// the shot plan makes them in order, each from its picture.
import { directorDirections, shotDescription } from './shot-directions';
import { msg } from '../../i18n';
import type { AIConfig, Card, Workflow, WorkflowStep } from '../../types';
import { askDirector, replyJson, worldBrief } from '../director/director-brain';
import { failedImage } from '../generation/failed-image';
import { modelSeconds } from '../production/BoardEditor';
import { preferenceOnly, uid } from '../project/project';
import type { ProjectWorld } from '../world/cast';
import type { WorldLibrary } from '../world/world-library';
import rules from '../../../../../plugins/frameout/skills/frameout-prompt/rules.md?raw';
import { DRAFT_LABEL } from '../canvas/card-links';

/** Shot pictures that are made and have no video yet, in reading order. */
export function shotsForVideo(cards: Card[]) {
  // A video that failed or was refused does not count: the shot can be tried again.
  const gone = ['failed', 'rejected', 'cancelled'];
  const made = new Set(
    cards
      .filter(card => card.sourceId && !gone.includes(card.job?.status ?? ''))
      .map(card => card.sourceId),
  );
  return cards
    .filter(
      card =>
        card.storyboard &&
        card.kind === 'image' &&
        card.label !== DRAFT_LABEL &&
        !failedImage(card) &&
        !card.missingMedia &&
        (!card.job || card.job.status === 'succeeded') &&
        !made.has(card.id),
    )
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

function request(shots: Card[], brief: string) {
  const lines = shots.map((card, index) => {
    const shot = card.storyboard!;
    const how = [shot.framing, shot.motion, `${shot.seconds} 秒`].filter(Boolean).join('，');
    const said = shot.dialogue ? `；台词：${shot.dialogue}` : '';
    const description = shotDescription(card.prompt ?? card.name, shot);
    const extra = directorDirections(shot, 'video');
    return [`${index + 1}.（${how}）首帧画面：${description}${said}`, extra]
      .filter(Boolean)
      .join('；');
  });
  return [
    '下面是同一部片子按顺序排好的镜头，每个镜头都已经有一张分镜图，作为视频的首帧。',
    '为每个镜头写一条 Seedance 图生视频提示词，按规则里“有首帧”的写法：只写从首帧开始发生什么、运镜、声音；时长用括号里的秒数；有台词就按规则写进去；前后镜头的动作要接得上。',
    '保留每个镜头给出的机位、光线、调色和转场要求，按配乐情绪、音效、台词情绪与语气描述声音。不要为留空的项目添加要求。',
    '这次只输出一个 JSON 对象，格式以这里为准：{"videos":[{"n":1,"prompt":""}]}，n 是镜头序号。',
    brief,
    `镜头：\n${lines.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Asks the director for every shot's video prompt; a shot it skipped gets a plain one. */
export async function writeVideoPrompts(o: {
  config: AIConfig;
  model: string;
  shots: Card[];
  world: ProjectWorld | undefined;
  library: WorldLibrary | null;
  signal?: AbortSignal;
}): Promise<string[]> {
  const automatic = o.shots.filter(card => !card.storyboard?.manual);
  const manual = (card: Card) => card.prompt?.trim() || '';
  if (o.shots.some(card => card.storyboard?.manual && !manual(card)))
    throw new Error(msg('请先补齐手写提示词', 'Fill in the manual prompts first.'));
  if (!automatic.length) return o.shots.map(manual);
  const reply = await askDirector({
    config: o.config,
    model: o.model,
    system: rules,
    prompt: request(automatic, worldBrief(o.world, o.library)),
    signal: o.signal,
  });
  const videos = replyJson(reply)?.videos;
  const byNumber = new Map<number, string>();
  if (Array.isArray(videos))
    for (const item of videos as { n?: unknown; prompt?: unknown }[])
      if (typeof item?.prompt === 'string' && item.prompt.trim())
        byNumber.set(Number(item.n), item.prompt.trim().slice(0, 4000));
  if (!byNumber.size)
    throw new Error(
      msg('导演没写出视频提示词，请再试一次', 'The director wrote no videos. Try again.'),
    );
  let number = 0;
  return o.shots.map(card => {
    const shot = card.storyboard!;
    if (shot.manual) return manual(card);
    const prompt = byNumber.get(++number);
    if (prompt) return prompt;
    const fallback = [
      shot.motion && `${shot.motion}。`,
      '画面中的人物自然地动起来。',
      shot.dialogue,
    ]
      .filter(Boolean)
      .join('');
    return [fallback, directorDirections(shot, 'video')].filter(Boolean).join(' ');
  });
}

/** A shot plan that makes each shot's video from its picture, for as long as the shot runs. */
export function videoPlan(shots: Card[], prompts: string[], config: AIConfig): Workflow {
  const steps = shots.map((card, index): WorkflowStep => ({
    id: uid(),
    prompt: prompts[index],
    mode: 'video',
    lineAtGeneration: frameLine(card),
    status: 'queued',
    inputs: [{ source: 'card', id: card.id, role: 'firstFrame' }],
    config: preferenceOnly({
      ...config,
      duration: modelSeconds(card.storyboard!.seconds, config),
    }),
  }));
  return {
    id: uid(),
    createdAt: Date.now(),
    status: 'draft',
    steps,
    events: [],
    config: preferenceOnly(config),
  };
}
