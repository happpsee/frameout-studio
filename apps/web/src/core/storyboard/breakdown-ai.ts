// AI 拆分镜: a chat model reads a script and returns its shots, each with who is in it, and the
// people, props and places of the story, matched to the world's assets where they are the same.
import { createClient } from '@frameout/shared';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState } from '../../types';
import type { ProjectWorld } from '../world/cast';
import { ASSET_KINDS, type AssetKind, type WorldLibrary } from '../world/world-library';

/** Ark's fast, cheap chat model; it must be enabled in the user's Ark account like the others. */
export const STORYBOARD_MODEL = 'doubao-seed-2-1-lite-260915';
const MAX_SHOTS = 40;

/** How finely a script is cut: few long shots, one per beat, or a detailed storyboard. */
export type Density = 'few' | 'normal' | 'many';
export const DENSITIES: Density[] = ['few', 'normal', 'many'];
export const densityLabel = (density: Density) =>
  density === 'few'
    ? msg('镜头少', 'Fewer shots')
    : density === 'many'
      ? msg('镜头多', 'More shots')
      : msg('镜头适中', 'Balanced');

/** The rule for the model, with a rough count from the script's sentences: models keep to numbers. */
function densityRule(script: string, density: Density) {
  const sentences = script.split(/[。！？!?\n]+/).filter(part => part.trim().length > 1).length;
  const factor = { few: 0.35, normal: 1, many: 2 }[density];
  const target = Math.min(MAX_SHOTS, Math.max(1, Math.round(sentences * factor)));
  const how = {
    few: '镜头少而精：一个场面或一段连续动作合成一个镜头，宁可长一点也不要碎',
    normal: '每个关键动作或一句台词一个镜头，不要为一个小反应单独开镜头',
    many: '按专业分镜拆细：动作、反应、道具特写都可以单独成镜头',
  }[density];
  return `- ${how}，大约 ${target} 个镜头。`;
}

export interface AiShot {
  /** What the picture shows, written as an image prompt, naming people as the world does. */
  prompt: string;
  framing: string;
  motion: string;
  seconds: number;
  /** "老周：东西带来了？", or ''. */
  dialogue: string;
  /** Names of the people, props and places in the shot, as in `people`. */
  who: string[];
}
export interface AiPerson {
  name: string;
  /** Other names the script uses for them ("周叔"). */
  aliases: string[];
  kind: AssetKind;
  description: string;
  /** The world asset they are, when the model or the names say so. */
  assetId?: string;
}
export interface Breakdown {
  shots: AiShot[];
  people: AiPerson[];
}

/** The chat model this provider uses: Ark's own, or the one set for the AI director. */
export function storyboardModel(config: AIConfig, project: ProjectState) {
  if (config.provider === 'ark') return STORYBOARD_MODEL;
  return project.director?.provider === config.provider ? project.director.model : '';
}

function request(
  script: string,
  density: Density,
  world: ProjectWorld | undefined,
  library: WorldLibrary | null,
) {
  const setting = library?.worlds.find(item => item.id === world?.id)?.setting ?? '';
  const known = (library?.assets ?? [])
    .filter(asset => asset.worldId === world?.id)
    .map(asset =>
      [
        `- ${asset.name}（${asset.kind}）`,
        asset.aliases.length && `又叫 ${asset.aliases.join('、')}`,
        asset.description,
      ]
        .filter(Boolean)
        .join('，'),
    );
  return [
    '把下面的剧本拆成分镜，只回复一个 JSON 对象，不要别的文字。格式：',
    '{"shots":[{"prompt":"","framing":"","motion":"","seconds":5,"dialogue":"","who":[]}],',
    '"people":[{"name":"","aliases":[],"kind":"character","match":"","description":""}]}',
    '规则：',
    '- 每个镜头一个画面，按剧本顺序；prompt 用剧本的语言写成生图提示词：景别、主体、动作、环境、光线，一两句话，写清楚谁在画面里。',
    '- framing 是景别（远景/全景/中景/近景/特写），motion 是运镜（固定/推进/拉远/摇镜/跟拍/手持），seconds 是 3 到 10 的整数。',
    '- dialogue 是这个镜头里的台词，写成“说话人：台词”，没有就留空；台词不要写进 prompt。',
    '- people 列出出场的人物、重要道具和场景，kind 只能是 character、prop、scene。',
    '- 已有设定里的同一个人/物，match 填它在设定里的名字，prompt 和 who 里也用这个名字；剧本里的别的叫法放进 aliases。',
    '- 设定里没有的，match 留空，description 写一句外貌或样子。',
    densityRule(script, density),
    `- 最多 ${MAX_SHOTS} 个镜头。`,
    setting && `世界设定：${setting}`,
    known.length ? `已有设定：\n${known.join('\n')}` : '已有设定：没有',
    `剧本：\n${script}`,
  ]
    .filter(Boolean)
    .join('\n');
}

const text = (value: unknown, max = 600) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value: unknown) =>
  Array.isArray(value) ? value.map(item => text(item, 40)).filter(Boolean) : [];

/** The model's reply, which should be one JSON object but may come wrapped in a code fence. */
export function readBreakdown(
  content: string,
  world: ProjectWorld | undefined,
  library: WorldLibrary | null,
): Breakdown {
  let raw: { shots?: unknown; people?: unknown } | null = null;
  try {
    raw = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
  } catch {
    /* Said below. */
  }
  const shots = (Array.isArray(raw?.shots) ? raw.shots : [])
    .slice(0, MAX_SHOTS)
    .flatMap((item: Record<string, unknown>) => {
      const prompt = text(item?.prompt).replace(/\s+/g, ' ');
      if (!prompt) return [];
      const seconds = Math.round(Number(item.seconds));
      return [
        {
          prompt,
          framing: text(item.framing, 12),
          motion: text(item.motion, 12),
          seconds: seconds >= 1 && seconds <= 30 ? seconds : 5,
          dialogue: text(item.dialogue, 300),
          who: list(item.who),
        },
      ];
    });
  if (!shots.length)
    throw new Error(
      msg('AI 没有拆出镜头，换个说法或再试一次', 'The AI returned no shots. Try again.'),
    );
  const assets = (library?.assets ?? []).filter(asset => asset.worldId === world?.id);
  const byName = (name: string) =>
    name ? assets.find(asset => asset.name === name || asset.aliases.includes(name)) : undefined;
  const seen = new Set<string>();
  const people = (Array.isArray(raw?.people) ? raw.people : []).flatMap(
    (item: Record<string, unknown>) => {
      const name = text(item?.name, 40);
      if (!name || seen.has(name)) return [];
      seen.add(name);
      const asset = byName(text(item.match, 40)) ?? byName(name);
      const kind = ASSET_KINDS.includes(item.kind as AssetKind) ? (item.kind as AssetKind) : null;
      return [
        {
          name: asset?.name ?? name,
          aliases: [...new Set([name, ...list(item.aliases)])].filter(
            alias => alias !== (asset?.name ?? name),
          ),
          kind: asset?.kind ?? kind ?? 'character',
          description: text(item.description, 300),
          ...(asset ? { assetId: asset.id } : {}),
        },
      ];
    },
  );
  return { shots, people };
}

/** Asks the chat model for the script's shots. Throws with a message the user can act on. */
export async function breakDownScript(o: {
  script: string;
  density: Density;
  config: AIConfig;
  model: string;
  world: ProjectWorld | undefined;
  library: WorldLibrary | null;
  signal?: AbortSignal;
}): Promise<Breakdown> {
  if (!o.model)
    throw new Error(
      msg(
        '先在「AI 导演」里填一个对话模型，拆分镜会用它',
        'Set a chat model in the AI director first; the breakdown uses it.',
      ),
    );
  const reply = await createClient(o.config).directorChat({
    model: o.model,
    prompt: request(o.script, o.density, o.world, o.library),
    history: [],
    images: [],
    quick: true,
    signal: o.signal,
  });
  return readBreakdown(reply, o.world, o.library);
}
