// 台词变字幕: a storyboard shot's line of dialogue, written down when the script was broken into
// shots, becomes a subtitle under that shot in the film. It follows the shot's picture, so moving
// the shot moves its line too.
import type { Card, ProjectState, Shot, Subtitle } from '../../types';
import { randomId } from '../project/random-id';
import { shotStarts } from '../film/sound-clips';

/** What is said, without who says it: "老周：“东西带来了？”" → "东西带来了？". */
export function spokenLine(dialogue: string) {
  const said = dialogue.replace(/^[^：:]{1,12}[：:]\s*/, '').trim();
  return said.replace(/^[“"「『]+|[”"」』]+$/g, '').trim();
}

/** The film's shots whose picture came from a storyboard shot with a line, and that line. */
export function filmLines(project: Pick<ProjectState, 'cards' | 'sequence'>) {
  const byId = new Map(project.cards.map(card => [card.id, card]));
  return project.sequence.flatMap(shot => {
    const card = byId.get(shot.cardId);
    // The shot's card is the video made from a storyboard picture, or the picture itself.
    const source: Card | undefined = card?.storyboard ? card : byId.get(card?.sourceId ?? '');
    const dialogue = source?.storyboard?.dialogue?.trim() ?? '';
    return dialogue ? [{ shot, dialogue }] : [];
  });
}

/** Shots in the film whose picture came from a storyboard shot with a line and no subtitle yet. */
export function linesWithoutSubtitles(
  project: Pick<ProjectState, 'cards' | 'sequence' | 'subtitles'>,
) {
  const captioned = new Set((project.subtitles ?? []).map(item => item.follow?.shotId));
  return filmLines(project).flatMap(({ shot, dialogue }) => {
    const line = spokenLine(dialogue);
    return line && !captioned.has(shot.id) ? [{ shot, line }] : [];
  });
}

/** A subtitle for the line, a moment into the shot and gone before it ends. */
function subtitleFor(shot: Shot, line: string, start: number): Subtitle {
  const lead = Math.min(0.3, shot.duration / 10);
  const length = Math.max(
    1,
    Math.min(shot.duration - lead - 0.2, Math.max(1.5, line.length * 0.3)),
  );
  return {
    id: randomId(),
    text: line,
    at: start + lead,
    length: Math.round(length * 100) / 100,
    follow: { shotId: shot.id, time: (shot.from ?? 0) + lead },
  };
}

/** Adds a subtitle for every line the film's storyboard shots have and lack; returns how many. */
export function addLineSubtitles(draft: ProjectState) {
  const starts = shotStarts(draft.sequence);
  const missing = linesWithoutSubtitles(draft);
  draft.subtitles ??= [];
  for (const { shot, line } of missing)
    draft.subtitles.push(subtitleFor(shot, line, starts.get(shot.id) ?? 0));
  return missing.length;
}
