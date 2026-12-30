import type { ProjectState } from '../../types';
import { heardLines } from '../voice/voices';
import { filmPlan } from './film-plan';
import { addTranscript, speechTargets, speechWav, type SpeechTarget } from './speech-media';
import type { PlacedSubtitle } from './subtitle-style';

type Span = { start: number; end: number };
export type Part = { target: SpeechTarget; at: number; offset: number; length: number };
type Heard = { part: Part; cues: PlacedSubtitle[] };

function subtract(spans: Span[], mask: Span) {
  return spans.flatMap(({ start, end }) => {
    if (mask.start >= end || mask.end <= start) return [{ start, end }];
    const pieces: Span[] = [];
    if (start < mask.start) pieces.push({ start, end: mask.start });
    if (end > mask.end) pieces.push({ start: mask.end, end });
    return pieces;
  });
}

/** Upload only audible ranges. Replacement audio can split the picture's sound into several requests. */
export function recognitionParts(project: ProjectState) {
  const plan = filmPlan({ ...project, music: undefined });
  const positions = new Map<string, number>();
  let total = 0;
  for (const shot of plan.shots) {
    if (shot.volume > 0) positions.set('shot-' + shot.shotId, total);
    total += shot.duration;
  }
  const masks: Span[] = [];
  for (const { clip } of plan.sounds) {
    if (clip.volume > 0) positions.set('sound-' + clip.id, clip.at);
    if (clip.mode === 'replace') masks.push({ start: clip.at, end: clip.at + clip.length });
  }
  return speechTargets(project)
    .flatMap(target => {
      const at = positions.get(target.id);
      if (at === undefined) return [];
      const length = Math.min(target.length, (target.card.duration || Infinity) - target.from);
      const start = Math.max(at, 0);
      const end = Math.min(at + length, total);
      if (!(end > start)) return [];
      let spans = [{ start, end }];
      if (target.id.startsWith('shot-')) for (const mask of masks) spans = subtract(spans, mask);
      return spans
        .filter(span => span.end - span.start >= 0.001)
        .map(span => ({
          target,
          at: span.start,
          offset: span.start - at,
          length: span.end - span.start,
        }));
    })
    .sort((a, b) => a.at - b.at);
}

export function samePart(a: Part, b: Part) {
  const x = a.target;
  const y = b.target;
  return (
    x.id === y.id &&
    x.card.id === y.card.id &&
    x.card.src === y.card.src &&
    x.card.mediaId === y.card.mediaId &&
    x.from === y.from &&
    x.length === y.length &&
    x.shotId === y.shotId &&
    x.anchorTime === y.anchorTime &&
    a.at === b.at &&
    a.offset === b.offset &&
    a.length === b.length
  );
}

export type Outcome = {
  heard: Heard[];
  skipped: number;
  stopped?: 'cancelled' | 'changed' | 'failed';
};

/** A failed or interrupted request can already have been billed. Never replay it. */
export async function recognizeFilm(
  parts: Part[],
  current: (part: Part) => boolean,
  progress: (index: number) => void,
  signal: AbortSignal,
) {
  const outcome: Outcome = { heard: [], skipped: 0 };
  for (const [index, part] of parts.entries()) {
    const reason = (): Outcome['stopped'] =>
      signal.aborted ? 'cancelled' : !current(part) ? 'changed' : undefined;
    const before = reason();
    if (before) return { ...outcome, stopped: before };
    progress(index);
    const { target, offset, length } = part;
    const wav = await speechWav({ ...target, from: target.from + offset, length }, signal).catch(
      () => null,
    );
    const after = reason();
    if (after) return { ...outcome, stopped: after };
    if (!wav) {
      outcome.skipped++;
      continue;
    }
    try {
      const cues = await heardLines(wav, signal);
      if (signal.aborted) {
        outcome.stopped = 'cancelled';
        break;
      }
      if (!current(part)) {
        outcome.stopped = 'changed';
        break;
      }
      outcome.heard.push({ part, cues });
    } catch {
      outcome.stopped = signal.aborted ? 'cancelled' : 'failed';
      break;
    }
  }
  return outcome;
}

/** Re-check the exact approved recording and place replies back on the original cut. */
export function addHeard(draft: ProjectState, heard: Heard[]) {
  const before = draft.subtitles?.length ?? 0;
  const parts = recognitionParts(draft);
  let changed = 0;
  for (const { part, cues } of heard) {
    if (!parts.some(p => samePart(p, part))) {
      changed++;
      continue;
    }
    const placed = cues.flatMap(cue => {
      const start = Math.max(0, cue.at);
      const end = Math.min(cue.at + cue.length, part.length);
      return end > start ? [{ text: cue.text, at: start + part.offset, length: end - start }] : [];
    });
    if (placed.length) addTranscript(draft, part.target, placed);
  }
  return { added: (draft.subtitles?.length ?? 0) - before, changed };
}
