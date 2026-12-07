// The one AI director behind every helper in the studio: breaking a script into shots, rewriting
// a prompt, writing the videos of a storyboard and the 导演 chat. One chat model, one way to ask
// it, and one account of the world and its cast, so they all say the same thing.
import { createClient, isAccountKey } from '@frameout/shared';
import {
  DEEPSEEK_MODEL,
  refreshAccount,
  sourced,
  usesDeepseek,
} from '../../shell/settings/account';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState } from '../../types';
import { castInText, castMembers, type CastHit, type ProjectWorld } from '../world/cast';
import type { WorldLibrary } from '../world/world-library';

/** Ark's fast, cheap chat model; it must be enabled in the user's Ark account like the others. */
export const DIRECTOR_MODEL = 'doubao-seed-2-1-lite-260915';

/**
 * The chat model the director uses with this provider: the one set in the 导演 chat, else on Ark
 * its own fast model. Other providers have no default, so it stays empty until one is set.
 */
export function directorModel(config: AIConfig, project: Pick<ProjectState, 'director'>) {
  if (usesDeepseek()) return DEEPSEEK_MODEL;
  const saved = project.director?.provider === config.provider ? project.director.model : '';
  return saved.trim() || (config.provider === 'ark' ? DIRECTOR_MODEL : '');
}

/** Asks the director once, without its deep thinking. Throws with a message the user can act on. */
export async function askDirector(o: {
  config: AIConfig;
  model: string;
  prompt: string;
  /** Rules for this task in place of the director's general ones. */
  system?: string;
  signal?: AbortSignal;
}): Promise<string> {
  // Paid from the 帧外账号 when the director is set to it: then always Ark's director model.
  const config = sourced(o.config, 'director');
  const model = isAccountKey(config.key)
    ? DIRECTOR_MODEL
    : config.provider === 'deepseek'
      ? DEEPSEEK_MODEL
      : o.model;
  if (!config.key)
    throw new Error(msg('先连接一个生成服务，导演要用它', 'Connect a provider first.'));
  if (!model)
    throw new Error(
      msg(
        '先在「AI 导演」里填一个对话模型，导演会用它',
        'Set a chat model in the AI director first.',
      ),
    );
  const reply = await createClient(config).directorChat({
    model,
    prompt: o.prompt,
    history: [],
    images: [],
    system: o.system,
    quick: true,
    signal: o.signal,
  });
  if (isAccountKey(config.key)) void refreshAccount();
  return reply;
}

/** The first JSON object in a reply, which may come wrapped in words or a code fence. */
export function replyJson(content: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1),
    );
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const who = ({ asset, look }: CastHit) => {
  const name = asset.looks.length > 1 ? `${asset.name}（${look.name}）` : asset.name;
  const about = [asset.description, look.description].filter(Boolean).join('；');
  return about ? `${name}：${about}` : name;
};

/**
 * What the director is told of the world: its setting, and the cast members `text` names (or,
 * without text, the whole cast) with what is written about them. Empty outside a world.
 */
export function worldBrief(
  world: ProjectWorld | undefined,
  library: WorldLibrary | null,
  text?: string,
) {
  if (!world || !library) return '';
  const setting = library.worlds.find(item => item.id === world.id)?.setting.trim();
  const hits = text === undefined ? castMembers(world, library) : castInText(text, world, library);
  return [
    setting && msg(`世界设定：${setting}`, `World: ${setting}`),
    hits.length &&
      msg(`出场的人和物：${hits.map(who).join('\n')}`, `Cast: ${hits.map(who).join('\n')}`),
  ]
    .filter(Boolean)
    .join('\n');
}
