// 按集规划: a whole novel or script split into episodes of about the length asked for. The text
// is only cut between paragraphs, never rewritten, so a finished script keeps every line. The
// director picks where each episode starts and names it; without it, the length alone decides.
import type { AIConfig } from '../../types';
import { askDirector, DIRECTOR_MODEL, replyJson } from '../director/director-brain';

export type PlannedEpisode = { title: string; text: string; seconds: number };

const heading =
  /^(?:#{1,6}\s+|第[零〇一二三四五六七八九十百千万两\d]+[章节集回幕]|(?:chapter|episode)\s+[\divxlc]+\b)/i;

/** About how long a paragraph plays on screen: four Chinese characters, or 2.5 words, a second. */
export function paragraphSeconds(text: string) {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const words =
    text
      .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' ')
      .match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(cjk / 4 + words / 2.5));
}

export const paragraphsOf = (source: string) =>
  source
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

/** Episodes from where each starts (paragraph numbers, the first 0) and their titles. */
export function episodesFrom(paragraphs: string[], starts: { start: number; title: string }[]) {
  return starts.map((item, index) => {
    const lines = paragraphs.slice(item.start, starts[index + 1]?.start ?? paragraphs.length);
    return {
      title: item.title,
      text: lines.join('\n'),
      seconds: lines.reduce((total, line) => total + paragraphSeconds(line), 0),
    };
  });
}

/** Without the director: a new episode at each chapter heading, or when the length is reached. */
export function planByLength(paragraphs: string[], target: number) {
  const starts: { start: number; title: string }[] = [];
  let seconds = 0;
  paragraphs.forEach((line, index) => {
    const isHeading = line.length < 60 && heading.test(line);
    const full = seconds > 0 && seconds + paragraphSeconds(line) > target * 1.2;
    if (!starts.length || (isHeading && seconds >= target * 0.5) || full) {
      starts.push({ start: index, title: isHeading ? line.replace(/^#+\s*/, '') : '' });
      seconds = 0;
    }
    seconds += paragraphSeconds(line);
  });
  return episodesFrom(paragraphs, starts);
}

/** Starts the director gave that make sense: the first at 0, each after the last, all inside. */
export function validStarts(value: unknown, count: number) {
  if (!Array.isArray(value)) return null;
  const starts = value.map(item => ({
    start: Number((item as { start?: unknown })?.start),
    title: String((item as { title?: unknown })?.title ?? '').slice(0, 40),
  }));
  const ordered = starts.every(
    (item, i) =>
      Number.isInteger(item.start) &&
      item.start >= 0 &&
      item.start < count &&
      (i === 0 ? item.start === 0 : item.start > starts[i - 1].start),
  );
  return ordered && starts.length ? starts : null;
}

const SYSTEM =
  '你是短剧的分集编剧。用户给出一部小说或剧本的全部段落，每段前面是段号和这段大约能演几秒。' +
  '把它分成若干集，每集接近目标时长；在情节的自然转折处分集，每集结尾最好留一个钩子。' +
  '只决定每集从第几段开始，不改写、不删减任何内容。为每集起一个不超过 12 个字的集名。' +
  '只回答 JSON：{"episodes":[{"start":0,"title":"集名"}]}，start 是段号，第一集从 0 开始，依次递增。';

/** The director's plan: each paragraph by number, its seconds and its opening words. */
export async function planWithDirector(o: {
  config: AIConfig;
  paragraphs: string[];
  target: number;
  signal?: AbortSignal;
}) {
  // Long books are shown by each paragraph's opening, so the whole book fits in one request.
  const room = Math.max(24, Math.floor(120_000 / o.paragraphs.length));
  const lines = o.paragraphs.map(
    (line, i) =>
      `${i}|${paragraphSeconds(line)}秒|${line.length > room ? line.slice(0, room) + '…' : line}`,
  );
  const reply = await askDirector({
    config: o.config,
    model: o.config.provider === 'ark' ? DIRECTOR_MODEL : '',
    system: SYSTEM,
    prompt: `目标：每集约 ${o.target} 秒。\n\n${lines.join('\n')}`,
    signal: o.signal,
  });
  const starts = validStarts(replyJson(reply)?.episodes, o.paragraphs.length);
  if (!starts) throw new Error('导演给的分集看不懂，可以再试一次，或者按长度自动分');
  return episodesFrom(o.paragraphs, starts);
}
