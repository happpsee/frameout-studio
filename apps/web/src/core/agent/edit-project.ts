import { msg } from '../../i18n';
import type { Note, ProjectState, SoundClip } from '../../types';
import { removeCards } from '../canvas/canvas-selection';
import { addReference, cardLinks, removeReference, renameLink } from '../canvas/card-links';
import { createNote, noteLengthError } from '../canvas/notes';
import { addText, removeText } from '../canvas/text-links';
import { clampSound, followShot, hasSound, placeSound, releaseSounds } from '../film/sound-clips';
import {
  cutFromShot,
  MIN_SHOT,
  moveShot,
  removeShots,
  setShotFades,
  setShotVolume,
  splitShot,
  trimShot,
} from '../film/film-commands';
import { restoreMusic, setMusic } from '../film/music';
import { cleanSubtitle, draftSubtitles, newSubtitle } from '../film/subtitles';
import { serializeProject, uid } from '../project/project';
import { AgentCommandError } from './agent-bridge';

/**
 * A short fingerprint of what an agent can change. An edit carries the version it read, and is
 * refused when the project has changed since (the user may be working at the same time).
 * Where the camera is and what is selected do not count.
 */
export function projectVersion(project: ProjectState) {
  const { camera: _camera, selected: _selected, ...content } = serializeProject(project);
  const text = JSON.stringify(content);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

type Args = Record<string, unknown>;
const str = (args: Args, key: string) => {
  if (typeof args[key] !== 'string' || !args[key])
    throw new Error(msg(`缺少 ${key}`, `Missing ${key}`));
  return args[key] as string;
};
const num = (args: Args, key: string) => {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(msg(`${key} 需为数字`, `${key} must be a number`));
  return value;
};
const optional = <T>(args: Args, key: string, read: (args: Args, key: string) => T) =>
  args[key] === undefined ? undefined : read(args, key);

function card(draft: ProjectState, id: string) {
  const found = draft.cards.find(item => item.id === id);
  if (!found) throw new Error(msg(`没有这张卡片：${id}`, `Card not found: ${id}`));
  return found;
}
function note(draft: ProjectState, id: string): Note {
  const found = draft.notes?.find(item => item.id === id.replace(/^note:/, ''));
  if (!found) throw new Error(msg(`没有这条文本：${id}`, `Text note not found: ${id}`));
  return found;
}
function editNote(target: Note, args: Args) {
  const title = optional(args, 'title', str) ?? target.title;
  const text = optional(args, 'text', str) ?? target.text;
  const error = noteLengthError({ title, text });
  if (error) throw new Error(error);
  Object.assign(target, { title, text });
}
function sound(draft: ProjectState, id: string) {
  const index = draft.sounds?.findIndex(item => item.id === id) ?? -1;
  if (index < 0) throw new Error(msg(`没有这段声音：${id}`, `Audio clip not found: ${id}`));
  return index;
}

/** One change. Returns ids it created, if any; throws a message when it cannot be done. */
const OPERATIONS: Record<string, (draft: ProjectState, args: Args) => object | void> = {
  link(draft, args) {
    const from = str(args, 'from');
    const to = card(draft, str(args, 'to')).id;
    const linked = from.startsWith('note:')
      ? addText(draft, note(draft, from).id, to)
      : addReference(draft, card(draft, from).id, to);
    if (!linked)
      throw new Error(
        msg(
          '这条线已经有了，或者会连成一个圈',
          'This connection already exists or would create a cycle.',
        ),
      );
  },
  unlink(draft, args) {
    const from = str(args, 'from');
    const to = str(args, 'to');
    if (from.startsWith('note:')) removeText(draft, `${from}>${to}:text`);
    else removeReference(draft, `${from}>${to}:reference`);
  },
  rename_link(draft, args) {
    const link = cardLinks(draft.cards).find(
      item => item.from.id === str(args, 'from') && item.to.id === str(args, 'to'),
    );
    if (!link) throw new Error(msg('没有这条线', 'Connection not found.'));
    renameLink(draft, link, str(args, 'name'));
  },
  move_card(draft, args) {
    Object.assign(card(draft, str(args, 'cardId')), { x: num(args, 'x'), y: num(args, 'y') });
  },
  rename_card(draft, args) {
    card(draft, str(args, 'cardId')).name = str(args, 'name').slice(0, 80);
  },
  delete_cards(draft, args) {
    const ids = Array.isArray(args.cardIds) ? args.cardIds.map(String) : [];
    ids.forEach(id => card(draft, id));
    removeCards(draft, ids);
  },
  add_note(draft, args) {
    const kind = args.kind === 'script' ? 'script' : 'text';
    const point = { x: optional(args, 'x', num) ?? 0, y: optional(args, 'y', num) ?? 0 };
    const created = createNote(kind, point, draft.notes ?? []);
    editNote(created, args);
    (draft.notes ??= []).push(created);
    return { noteId: `note:${created.id}` };
  },
  update_note(draft, args) {
    editNote(note(draft, str(args, 'noteId')), args);
  },
  delete_note(draft, args) {
    const id = note(draft, str(args, 'noteId')).id;
    draft.notes = draft.notes?.filter(item => item.id !== id);
    for (const item of draft.cards) item.textIds = item.textIds?.filter(text => text !== id);
  },
  set_consistency(draft, args) {
    const references = Array.isArray(args.references)
      ? args.references.map(id => card(draft, String(id)).id)
      : (draft.consistency?.references ?? []);
    draft.consistency = {
      notes: optional(args, 'notes', str) ?? draft.consistency?.notes ?? '',
      references,
    };
  },
  set_film(draft, args) {
    if (!Array.isArray(args.shots))
      throw new Error(msg('shots 需为数组', 'shots must be an array.'));
    // The shots are all replaced: sounds tied to them stay where they were.
    releaseSounds(
      draft,
      draft.sequence.map(shot => shot.id),
    );
    draft.sequence = args.shots.map(raw => {
      const shot = (raw ?? {}) as Args;
      const source = card(draft, str(shot, 'cardId'));
      const from = optional(shot, 'from', num) ?? 0;
      const seconds = optional(shot, 'seconds', num) ?? (source.duration ?? 4) - from;
      return { id: uid(), cardId: source.id, duration: Math.min(15, Math.max(MIN_SHOT, seconds)) };
    });
    // Starting points and loudness go through the same checks as a trim made by hand.
    args.shots.forEach((raw, index) => {
      const shot = (raw ?? {}) as Args;
      const id = draft.sequence[index].id;
      const from = optional(shot, 'from', num);
      if (from) trimShot(draft, { id, from });
      const volume = optional(shot, 'volume', num);
      if (volume !== undefined) setShotVolume(draft, { id, volume });
    });
  },
  trim_shot(draft, args) {
    trimShot(draft, {
      id: str(args, 'shotId'),
      from: optional(args, 'from', num),
      duration: optional(args, 'seconds', num),
      hold: args.hold === true,
    });
  },
  split_shot(draft, args) {
    return { shotId: splitShot(draft, { id: str(args, 'shotId'), at: num(args, 'at') }) };
  },
  cut_shot(draft, args) {
    cutFromShot(draft, {
      id: str(args, 'shotId'),
      start: num(args, 'start'),
      end: num(args, 'end'),
    });
  },
  remove_shots(draft, args) {
    const ids = Array.isArray(args.shotIds) ? args.shotIds.map(String) : [];
    if (!ids.length) throw new Error(msg('缺少 shotIds', 'Missing shotIds'));
    if (ids.length >= draft.sequence.length)
      throw new Error(msg('不能把镜头全部移出成片', 'Keep at least one shot in the film'));
    removeShots(draft, ids);
  },
  move_shot(draft, args) {
    moveShot(draft, { id: str(args, 'shotId'), index: num(args, 'index') - 1 });
  },
  set_shot(draft, args) {
    const id = str(args, 'shotId');
    const volume = optional(args, 'volume', num);
    if (volume !== undefined) setShotVolume(draft, { id, volume });
    setShotFades(draft, {
      id,
      fadeIn: optional(args, 'fadeIn', num),
      fadeOut: optional(args, 'fadeOut', num),
    });
  },
  add_sound(draft, args) {
    const source = card(draft, str(args, 'cardId'));
    if (!hasSound(source))
      throw new Error(
        msg('只能从视频或音频卡片取声音', 'Select a video or audio card to extract sound.'),
      );
    let clip: SoundClip = clampSound(
      {
        id: `s-${uid()}`,
        cardId: source.id,
        from: optional(args, 'from', num) ?? 0,
        length: optional(args, 'length', num) ?? source.duration ?? 5,
        at: optional(args, 'at', num) ?? 0,
        mode: args.mode === 'replace' ? 'replace' : 'mix',
        volume: optional(args, 'volume', num) ?? 1,
        fadeIn: optional(args, 'fadeIn', num),
        fadeOut: optional(args, 'fadeOut', num),
      },
      source,
    );
    if (args.follow === true) clip = followShot(clip, true, draft.sequence);
    (draft.sounds ??= []).push(clip);
    return { soundId: clip.id };
  },
  update_sound(draft, args) {
    const index = sound(draft, str(args, 'soundId'));
    const current = draft.sounds![index];
    const patch: Partial<SoundClip> = {};
    for (const key of ['from', 'length', 'volume', 'fadeIn', 'fadeOut'] as const)
      if (args[key] !== undefined) patch[key] = num(args, key);
    if (args.mode !== undefined) patch.mode = args.mode === 'replace' ? 'replace' : 'mix';
    let next: SoundClip = { ...current, ...patch };
    if (args.at !== undefined) next = placeSound(next, num(args, 'at'), draft.sequence);
    if (args.follow !== undefined) next = followShot(next, args.follow === true, draft.sequence);
    draft.sounds![index] = clampSound(
      next,
      draft.cards.find(item => item.id === current.cardId),
    );
  },
  set_music(draft, args) {
    setMusic(draft, str(args, 'cardId'));
    const patch: Record<string, unknown> = {};
    for (const key of ['volume', 'from', 'at', 'fadeIn', 'fadeOut'] as const)
      if (args[key] !== undefined) patch[key] = num(args, key);
    if (args.align !== undefined) patch.align = args.align === 'end' ? 'end' : 'start';
    draft.music = restoreMusic({ ...draft.music, ...patch }, draft.cards);
  },
  draft_subtitles(draft) {
    const drafts = draftSubtitles(draft);
    draft.subtitles = [...(draft.subtitles ?? []), ...drafts];
    return { subtitleIds: drafts.map(item => item.id) };
  },
  add_subtitle(draft, args) {
    let subtitle = newSubtitle(
      str(args, 'text'),
      num(args, 'at'),
      optional(args, 'length', num) ?? 2,
      draft.sequence,
    );
    if (args.follow === false) subtitle = followShot(subtitle, false, draft.sequence);
    draft.subtitles = [...(draft.subtitles ?? []), subtitle];
    return { subtitleId: subtitle.id };
  },
  update_subtitle(draft, args) {
    const id = str(args, 'subtitleId');
    const index = draft.subtitles?.findIndex(item => item.id === id) ?? -1;
    if (index < 0) throw new Error(`没有字幕 ${id}`);
    let next = { ...draft.subtitles![index] };
    if (args.text !== undefined) next.text = str(args, 'text');
    if (args.length !== undefined) next.length = num(args, 'length');
    if (args.at !== undefined) next = placeSound(next, num(args, 'at'), draft.sequence);
    if (args.follow !== undefined) next = followShot(next, args.follow === true, draft.sequence);
    draft.subtitles![index] = cleanSubtitle(next);
  },
  remove_subtitle(draft, args) {
    const id = str(args, 'subtitleId');
    if (!draft.subtitles?.some(item => item.id === id)) throw new Error(`没有字幕 ${id}`);
    draft.subtitles = draft.subtitles.filter(item => item.id !== id);
  },
  remove_music(draft) {
    delete draft.music;
  },
  remove_sound(draft, args) {
    draft.sounds!.splice(sound(draft, str(args, 'soundId')), 1);
  },
};

export const OPERATION_NAMES = Object.keys(OPERATIONS);

/**
 * Applies a batch of operations to a copy of the project. Any one failing fails the whole batch,
 * so the project is never left half-changed. Returns the changed copy and what each one created.
 */
export function applyOperations(project: ProjectState, operations: unknown) {
  if (!Array.isArray(operations) || !operations.length)
    throw new AgentCommandError(
      'INVALID_ARGS',
      msg('operations 需为非空数组', 'operations must be a nonempty array.'),
    );
  const draft = structuredClone(project);
  const results = operations.map((raw, index) => {
    const args = (raw ?? {}) as Args;
    const run = OPERATIONS[String(args.op)];
    try {
      if (!run)
        throw new Error(
          msg(
            `不认识的操作，可用：${OPERATION_NAMES.join('、')}`,
            `Unknown operation. Available operations: ${OPERATION_NAMES.join(', ')}`,
          ),
        );
      return { op: args.op, ...(run(draft, args) ?? {}) };
    } catch (error) {
      throw new AgentCommandError(
        'INVALID_OPERATION',
        msg(
          `第 ${index + 1} 个操作（${String(args.op)}）没有执行：${(error as Error).message}。整批都未修改。`,
          `Operation ${index + 1} (${String(args.op)}) failed: ${(error as Error).message}. No changes were applied.`,
        ),
      );
    }
  });
  return { draft, results };
}
