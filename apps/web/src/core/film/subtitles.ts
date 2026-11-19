import type { Card, ProjectState, Shot, Subtitle } from '../../types';
import { randomId } from '../project/random-id';
import { shotStarts, soundAt } from './sound-clips';

// Subtitles: lines of text over the film, each usually tied to the shot whose character says it.

const MIN = 0.3;
const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** A subtitle's numbers kept sensible: text trimmed, inside the film's start, not too short. */
export function cleanSubtitle(subtitle: Subtitle): Subtitle {
  return {
    ...subtitle,
    text: String(subtitle.text ?? '')
      .trim()
      .slice(0, 200),
    at: Math.max(0, finite(subtitle.at, 0)),
    length: Math.max(MIN, finite(subtitle.length, 2)),
  };
}

/** Subtitles read from a saved project; those with no text are dropped. */
export function restoreSubtitles(input: unknown): Subtitle[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap(raw => {
    if (!raw || typeof raw.id !== 'string' || typeof raw.text !== 'string' || !raw.text.trim())
      return [];
    const { id, text, at, length, follow } = raw as Subtitle;
    const clean = cleanSubtitle({ id, text, at, length });
    return [
      follow && typeof follow.shotId === 'string' && Number.isFinite(follow.time)
        ? { ...clean, follow: { shotId: follow.shotId, time: follow.time } }
        : clean,
    ];
  });
}

/** A new subtitle at second `at` of the film, tied to the shot playing there. */
export function newSubtitle(text: string, at: number, length: number, sequence: Shot[]): Subtitle {
  const starts = shotStarts(sequence);
  const shot = sequence.find(item => {
    const start = starts.get(item.id)!;
    return at >= start && at < start + item.duration;
  });
  const subtitle: Subtitle = cleanSubtitle({ id: `t-${randomId()}`, text, at, length });
  return shot
    ? {
        ...subtitle,
        follow: { shotId: shot.id, time: at - starts.get(shot.id)! + (shot.from ?? 0) },
      }
    : subtitle;
}

/** A line a character says in a shot's prompt: what, and from which second of the video. */
type Line = { text: string; time: number; until: number };

/**
 * The spoken lines in a video's prompt: text in 「」 right after 说：/道：/喊：/问：, timed by the
 * "X-Y秒：" stretch it is written in. Sound effects in 「」 (「叮」的一声) are not lines.
 */
export function promptLines(prompt: string): Line[] {
  const lines: Line[] = [];
  for (const row of prompt.split('\n')) {
    const span = /^\s*(\d+(?:\.\d+)?)\s*[-–~到]\s*(\d+(?:\.\d+)?)\s*秒[：:]/.exec(row);
    if (!span) continue;
    const start = Number(span[1]);
    const end = Number(span[2]);
    for (const match of row.matchAll(/(?:说|道|喊|问|叫)[：:]\s*「([^」]+)」/g)) {
      const text = match[1].trim();
      // Speech begins a moment into the stretch; about four characters a second.
      const time = Math.min(start + 0.2, end - 0.5);
      if (text)
        lines.push({
          text,
          time,
          until: Math.min(end, time + Math.max(1.2, text.length * 0.25 + 0.6)),
        });
    }
  }
  return lines;
}

const promptOf = (card?: Card) => (card?.job?.prompt || card?.prompt || '').trim();

/**
 * Draft subtitles from the lines written in the film's shot prompts, each tied to its shot and
 * placed where the prompt says it is spoken. Lines the film does not show (trimmed away) are left out.
 */
export function draftSubtitles(project: Pick<ProjectState, 'cards' | 'sequence'>): Subtitle[] {
  const starts = shotStarts(project.sequence);
  return project.sequence.flatMap(shot => {
    const card = project.cards.find(item => item.id === shot.cardId);
    if (card?.kind !== 'video') return [];
    const from = shot.from ?? 0;
    return promptLines(promptOf(card)).flatMap(line => {
      const time = Math.max(line.time, from);
      const until = Math.min(line.until, from + shot.duration);
      if (until - time < MIN) return [];
      return [
        {
          id: `t-${randomId()}`,
          text: line.text,
          at: Math.round((starts.get(shot.id)! + time - from) * 1000) / 1000,
          length: Math.round((until - time) * 100) / 100,
          follow: { shotId: shot.id, time },
        },
      ];
    });
  });
}

/** The subtitles with where they show in the film, for drawing them. */
export const placedSubtitles = (project: Pick<ProjectState, 'subtitles' | 'sequence'>) =>
  (project.subtitles ?? []).map(subtitle => ({
    text: subtitle.text,
    at: soundAt(subtitle, project.sequence),
    length: subtitle.length,
  }));
