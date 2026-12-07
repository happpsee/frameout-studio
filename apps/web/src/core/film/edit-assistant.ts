// 剪辑助手: the user says how to change the film in a sentence; the director turns it into the
// same edits the timeline and the agent use (core/agent/edit-project.ts), all or none applied.
// Larger changes are listed for the user to confirm before they are made.
import type { AIConfig, ProjectState } from '../../types';
import { applyOperations } from '../agent/edit-project';
import { askDirector, directorModel, replyJson } from '../director/director-brain';
import { shotStarts, soundAt } from './sound-clips';

export type EditOperation = Record<string, unknown> & { op: string };
export type EditPlan = { reply: string; operations: EditOperation[]; lines: string[] };

const OPS = [
  'trim_shot { shotId, from?, seconds? }：裁剪镜头，from 是从素材第几秒开始，seconds 是播几秒（0.1–15）',
  'split_shot { shotId, at }：在镜头内第 at 秒拆成两段',
  'cut_shot { shotId, start, end }：去掉镜头内第 start 到 end 秒',
  'remove_shots { shotIds }：把镜头移出成片',
  'move_shot { shotId, index }：把镜头挪到第 index 个（从 1 数）',
  'set_shot { shotId, volume?, fadeIn?, fadeOut? }：原声音量 0–1，从黑场淡入、淡出到黑场的秒数',
  'update_sound { soundId, volume?, at?, fadeIn?, fadeOut? }；remove_sound { soundId }',
  'add_subtitle { text, at, length? }；update_subtitle { subtitleId, text?, at?, length? }；remove_subtitle { subtitleId }',
];

const SYSTEM =
  '你是短片的剪辑助手。用户给出成片时间线和一句修改要求，你把要求翻成下面的操作，按顺序执行：\n' +
  OPS.map(line => `- ${line}`).join('\n') +
  '\n时间都用秒。只用时间线里出现的 id，不要编造。做不到的就不给操作，在 reply 里说为什么。' +
  '只回答 JSON：{"reply":"一句话说明你做了什么","operations":[{"op":"trim_shot","shotId":"…","seconds":3}]}';

const parts = (...items: (string | false)[]) => items.filter(Boolean).join('，');
const sec = (value: number) => `${Math.round(value * 10) / 10}秒`;

/** The film as the director is shown it: every shot, sound and subtitle with its id and times. */
export function timelineBrief(project: ProjectState) {
  const starts = shotStarts(project.sequence);
  const name = (cardId: string) => project.cards.find(card => card.id === cardId)?.name ?? '';
  const shots = project.sequence.map(
    (shot, i) =>
      `镜头${i + 1} id=${shot.id}「${name(shot.cardId)}」成片第${sec(starts.get(shot.id) ?? 0)}起，播${sec(shot.duration)}，从素材第${sec(shot.from ?? 0)}开始` +
      (shot.volume !== undefined ? `，音量${shot.volume}` : '') +
      (shot.fadeIn ? `，淡入${sec(shot.fadeIn)}` : '') +
      (shot.fadeOut ? `，淡出${sec(shot.fadeOut)}` : ''),
  );
  const sounds = (project.sounds ?? []).map(
    clip =>
      `声音 id=${clip.id}「${name(clip.cardId)}」成片第${sec(soundAt(clip, project.sequence))}起，长${sec(clip.length)}，音量${clip.volume}`,
  );
  const subtitles = (project.subtitles ?? []).map(
    item =>
      `字幕 id=${item.id}「${item.text}」成片第${sec(soundAt(item, project.sequence))}起，长${sec(item.length)}`,
  );
  return [...shots, ...sounds, ...subtitles].join('\n');
}

/** Each operation in words the user reads before confirming. */
export function describeOperation(project: ProjectState, operation: EditOperation) {
  const shot = (id: unknown) => {
    const index = project.sequence.findIndex(item => item.id === id);
    return index < 0 ? '镜头' : `第 ${index + 1} 镜`;
  };
  const subtitle = (id: unknown) =>
    `字幕「${project.subtitles?.find(item => item.id === id)?.text ?? ''}」`;
  const n = (key: string) => Number(operation[key]);
  switch (operation.op) {
    case 'trim_shot':
      return `${shot(operation.shotId)}：${parts(
        operation.from !== undefined && `从素材第 ${n('from')} 秒开始`,
        operation.seconds !== undefined && `播 ${n('seconds')} 秒`,
      )}`;
    case 'split_shot':
      return `${shot(operation.shotId)}：在第 ${n('at')} 秒处拆成两段`;
    case 'cut_shot':
      return `${shot(operation.shotId)}：去掉第 ${n('start')} 到 ${n('end')} 秒`;
    case 'remove_shots':
      return `移出成片：${((operation.shotIds as unknown[]) ?? []).map(shot).join('、')}`;
    case 'move_shot':
      return `${shot(operation.shotId)}：挪到第 ${n('index')} 个`;
    case 'set_shot':
      return `${shot(operation.shotId)}：${parts(
        operation.volume !== undefined && `音量 ${Math.round(n('volume') * 100)}%`,
        operation.fadeIn !== undefined && `淡入 ${n('fadeIn')} 秒`,
        operation.fadeOut !== undefined && `淡出 ${n('fadeOut')} 秒`,
      )}`;
    case 'add_subtitle':
      return `加字幕「${String(operation.text)}」，第 ${n('at')} 秒`;
    case 'update_subtitle':
      return `改${subtitle(operation.subtitleId)}`;
    case 'remove_subtitle':
      return `删${subtitle(operation.subtitleId)}`;
    case 'update_sound':
      return '调整一段声音';
    case 'remove_sound':
      return '删掉一段声音';
    default:
      return operation.op;
  }
}

/** Whether the user should see the change before it is made: several edits, or something taken out. */
export const needsConfirm = (operations: EditOperation[]) =>
  operations.length > 2 || operations.some(item => /^(remove|cut)/.test(item.op));

/** Asks the director how to make the change, and checks it can be made before anything changes. */
export async function planEdit(o: {
  config: AIConfig;
  project: ProjectState;
  request: string;
  signal?: AbortSignal;
}): Promise<EditPlan> {
  const reply = replyJson(
    await askDirector({
      config: o.config,
      model: directorModel(o.config, o.project),
      system: SYSTEM,
      prompt: `时间线：\n${timelineBrief(o.project)}\n\n要求：${o.request}`,
      signal: o.signal,
    }),
  );
  if (!reply) throw new Error('剪辑助手没听懂，换个说法再试一次');
  const operations = (Array.isArray(reply.operations) ? reply.operations : []).filter(
    (item): item is EditOperation =>
      Boolean(item) && typeof (item as EditOperation).op === 'string',
  );
  const said = typeof reply.reply === 'string' ? reply.reply : '';
  if (!operations.length) throw new Error(said || '这句话里没有要改的地方');
  applyOperations(o.project, operations); // Throws, naming the step, when it cannot be done.
  return {
    reply: said,
    operations,
    lines: operations.map(item => describeOperation(o.project, item)),
  };
}
