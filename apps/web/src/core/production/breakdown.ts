import { directions } from '../storyboard/shot-directions';
import { randomId } from '../project/random-id';
import { blankShot, type BoardShot, type Episode, type Product, type Production } from './book';

/** Draft reading time for local planning, using words for Latin text and characters for CJK. */
function estimateSeconds(text: string) {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const words =
    text
      .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' ')
      .match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return Math.min(30, Math.max(3, Math.ceil(cjk / 4 + words / 2.5)));
}

const heading =
  /^(?:#{1,6}\s+|第[零〇一二三四五六七八九十百千万两\d]+[章节集回]|(?:chapter|episode)\s+[\divxlc]+\b)/i;
function fromLine(line: string): BoardShot {
  const speech = line.match(/^([\p{L}\p{N} _·-]{1,18})[：:]\s*[「“"]?(.+?)[」”"]?$/u);
  return {
    ...blankShot(),
    seconds: estimateSeconds(line),
    action: speech ? '' : line,
    speaker: speech?.[1].trim() ?? '',
    dialogue: speech?.[2] ?? '',
  };
}
/** Keep decimals, titles, initialisms and punctuation inside the shot they belong to. */
function sentences(line: string): string[] {
  const result: string[] = [];
  const ends = /[。！？!?]+[」”"'’』)\]]*|\.+[」”"'’』)\]]*(?=\s|$|\p{Script=Han})/gu;
  let start = 0;
  for (const match of line.matchAll(ends)) {
    const end = match.index + match[0].length;
    const sentence = line.slice(start, end).trim();
    if (match[0].startsWith('.') && end < line.length) {
      const next = line.slice(end).trimStart();
      if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|No|Fig|e\.g|i\.e|vs)\.$/i.test(sentence)) continue;
      if (
        /\b(?:[A-Za-z]\.){2,}$|\b[A-Z]\.$/.test(sentence) &&
        !/^(?:I|He|She|It|They|We|You|The|Then|Next|This|That)\b/.test(next)
      )
        continue;
      if ((/\.{2,}$/.test(sentence) || /\betc\.$/i.test(sentence)) && /^[a-z]/.test(next)) continue;
    }
    if (sentence) result.push(sentence);
    start = end;
  }
  const rest = line.slice(start).trim();
  if (rest) result.push(rest);
  return result;
}

export function breakDown(source: string, target: number): Episode[] {
  if (!source.trim()) throw new Error('请先输入原稿或导入文本');
  const episodes: Episode[] = [];
  let current: Episode | undefined;
  let nextTitle = '';
  let seconds = 0;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length < 100 && heading.test(line)) {
      nextTitle = line.replace(/^#+\s*/, '');
      current = undefined;
      continue;
    }
    for (const text of sentences(line)) {
      const shot = fromLine(text);
      if (!current || (seconds && seconds + shot.seconds > target)) {
        current = {
          id: randomId(),
          title: nextTitle || '第 ' + (episodes.length + 1) + ' 集',
          shots: [],
        };
        episodes.push(current);
        nextTitle = '';
        seconds = 0;
      }
      current.shots.push(shot);
      seconds += shot.seconds;
    }
  }
  if (!episodes.length) throw new Error('原稿里只有标题，请补上正文');
  return episodes;
}
export function shotPrompt(
  shot: BoardShot,
  book: Production,
  product?: Product,
  target: 'image' | 'video' = 'video',
) {
  const choices = directions(shot, target);
  if (!shot.action.trim() && !shot.dialogue.trim() && !choices.length)
    throw new Error('所选分镜需要画面描述或对白');
  if (shot.productId && !product) throw new Error('分镜绑定的商品已删除，请重新选择');
  const parts = [
    shot.action,
    ...choices,
    target === 'video' && shot.ambience.trim() && '环境声：' + shot.ambience.trim(),
    (target === 'video' || !shot.action.trim()) &&
      shot.dialogue.trim() &&
      (shot.speaker.trim() || '人物') + '说：「' + shot.dialogue.trim() + '」',
    product && '商品：' + [product.name, product.description].filter(Boolean).join('，'),
    book.brief.trim() && '广告要求：' + book.brief.trim(),
  ];
  return parts.filter(Boolean).join('。').replace(/\s+/g, ' ').trim();
}
