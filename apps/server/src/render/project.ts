// Turn the studio's snapshot into an ordinary queued render. Only the current person's
// stored media are eligible. Never follow a card's src or accept caller-supplied clips.
import { RelayError } from '../relay.ts';
import { readStored, storedFile } from '../storage.ts';
import type { Renders } from './renders.ts';
import { readSpec, snapshotFiles, type Overlay } from './spec.ts';

type Card = { id: string; mediaId?: string; duration?: number; missingMedia?: boolean };
export interface Timeline {
  skipped: number;
  shots: {
    card: Card;
    from: number;
    duration: number;
    volume: number;
    fadeIn: number;
    fadeOut: number;
  }[];
  sounds: {
    card: Card;
    clip: Omit<Overlay, 'replace' | 'source' | 'fadeIn' | 'fadeOut'> & {
      mode: 'mix' | 'replace';
      fadeIn?: number;
      fadeOut?: number;
    };
  }[];
  subtitles: { text: string; at: number; length: number }[];
}

interface Options {
  user: number;
  root: string;
  caller: string;
  renders: Renders;
  options: Record<string, unknown>;
  callback?: string;
  project: Record<string, unknown> & { title: string };
  filmPlan: (project: Options['project']) => Timeline;
}

const invalid = (message: string) => new RelayError(400, 'INVALID_REQUEST', message);
const unavailable = () =>
  new RelayError(409, 'MEDIA_UNAVAILABLE', '请先完成生成并将成片素材保存到服务器');

// Browser storage preserves Blob.type, including MediaRecorder codec lists.
// Check the complete, length-prefixed value before staging only its base type.
function storedMime(value: string) {
  const match = /^(?:image|video|audio)\/[\w.+-]+/i.exec(value);
  if (!match || /[^ -~]/.test(value)) throw unavailable();
  const parameter = /^ *; *[\w.+-]+ *= *(?:"(?:[^"\\]|\\.)*"|[\w.+,-]+)/;
  let rest = value.slice(match[0].length);
  while (rest) {
    const field = parameter.exec(rest);
    if (!field) throw unavailable();
    rest = rest.slice(field[0].length);
  }
  return match[0].toLowerCase();
}

function stage({ user, root, renders, caller }: Options) {
  const files = new Map<string, string>();
  const source = async (card: Card) => {
    const key = card.mediaId;
    if (!key || card.missingMedia || !/^media-[0-9a-f]{32}$/.test(key)) throw unavailable();
    const known = files.get(key);
    if (known) return { file: known };
    const bytes = await readStored(storedFile(root, user, key));
    if (!bytes?.length || bytes.length <= bytes[0] + 1) throw unavailable();
    const offset = bytes[0] + 1;
    const mime = storedMime(bytes.toString('utf8', 1, offset));
    const { id } = await renders.saveFile(caller, mime, bytes.subarray(offset));
    files.set(key, id);
    return { file: id };
  };
  return { files, source };
}

function overlay(clip: Timeline['sounds'][number]['clip'], total: number) {
  const skip = Math.max(0, -clip.at);
  const at = Math.max(0, clip.at);
  const length = Math.min(total - at, clip.length - skip);
  if (length <= 0) return;
  const from = clip.from + skip;
  if (![from, at, length].every(n => Number.isFinite(n) && n >= 0 && n <= 36_000))
    throw invalid('音轨时间无效');
  return {
    at,
    from,
    length,
    volume: clip.volume,
    replace: clip.mode === 'replace',
    fadeIn: Math.min(length, Math.max(0, (clip.fadeIn ?? 0) - skip)),
    fadeOut: Math.min(length, clip.fadeOut ?? 0),
  };
}

export async function renderProject(args: Options) {
  const { renders, caller, project, options, callback } = args;
  const count = (project.sequence as unknown[]).length;
  if (!count || count > 200) throw invalid('项目成片需要 1 到 200 个镜头');
  const { files, source } = stage(args);
  try {
    const music = project.music as { cardId: string } | undefined;
    if (music) {
      const card = (project.cards as Card[]).find(item => item.id === music.cardId);
      if (!card) throw unavailable();
      const { file } = await source(card);
      // Files imported over the API may have never been opened in the browser.
      if (!Number.isFinite(card.duration) || !card.duration)
        card.duration = (await renders.probeFile(caller, file)).duration;
      if (!card.duration || card.duration < 0) throw unavailable();
    }
    const plan = args.filmPlan(project);
    const sounds = (project.sounds ?? []) as { cardId: string }[];
    const playable = new Set(plan.sounds.map(sound => sound.card.id));
    if (plan.skipped || sounds.some(clip => !playable.has(clip.cardId))) throw unavailable();
    if (plan.sounds.length > 256) throw invalid('项目的音轨片段过多（含配乐循环），最多 256 段');
    const total = plan.shots.reduce((sum, shot) => sum + shot.duration, 0);
    const clips = [];
    for (const { card, from, duration, volume, fadeIn, fadeOut } of plan.shots)
      clips.push({
        source: await source(card),
        start: from,
        end: from + duration,
        duration,
        volume,
        fadeIn,
        fadeOut,
      });
    const subtitles = plan.subtitles
      .flatMap(({ text, at, length }) => {
        const start = Math.max(0, at);
        const end = Math.min(total, at + length);
        return end > start ? [{ start, end, text }] : [];
      })
      .sort((a, b) => a.start - b.start);
    const { width, height, fps, burnSubtitles, metadata } = options;
    const spec = readSpec({ clips, width, height, fps, burnSubtitles, subtitles });
    spec.overlays = [];
    for (const { card, clip } of plan.sounds) {
      const span = overlay(clip, total);
      if (span) spec.overlays.push({ ...span, source: await source(card) });
    }
    // Music can be measured before the plan finds it is outside the film.
    const used = snapshotFiles(spec);
    for (const [key, file] of files) {
      if (used.has(file)) continue;
      await renders.removeFile(caller, file);
      files.delete(key);
    }
    spec.stagedFiles = [...used];
    return await renders.add(caller, spec, metadata, callback);
  } catch (error) {
    for (const id of files.values()) await renders.removeFile(caller, id).catch(() => {});
    throw error;
  }
}
