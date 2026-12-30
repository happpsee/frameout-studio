import type { ProjectState, UpdateProject } from '../../types';
import { heardLines } from '../voice/voices';
import { filmPlan } from './film-plan';
import { addTranscript, speechTargets, speechWav, type SpeechTarget } from './speech-media';
import type { PlacedSubtitle } from './subtitle-style';

type Span = { start: number; end: number };
export type Part = { target: SpeechTarget; at: number; offset: number; length: number };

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
  completed: number;
  added: number;
  skipped: number;
  stopped?: 'cancelled' | 'changed' | 'failed';
};

/** A failed or interrupted request can already have been billed. Never replay it. */
export async function recognizeFilm(
  parts: Part[],
  current: (part: Part) => boolean,
  progress: (index: number) => void,
  signal: AbortSignal,
  update: UpdateProject,
) {
  const outcome: Outcome = { completed: 0, added: 0, skipped: 0 };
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
    let cues: PlacedSubtitle[];
    try {
      cues = await heardLines(wav, signal);
    } catch {
      outcome.stopped = signal.aborted ? 'cancelled' : 'failed';
      break;
    }
    const stopped = reason();
    if (stopped) return { ...outcome, stopped };
    // Commit each accepted reply before the next request. Leaving the editor
    // can unmount the dialog and abort an in-flight segment at any time.
    if (cues.length) {
      let added: number | undefined;
      update(draft => {
        added = addHeard(draft, part, cues);
      });
      if (added === undefined) return { ...outcome, stopped: 'changed' as const };
      outcome.added += added;
    }
    outcome.completed++;
  }
  return outcome;
}

/** Re-check the exact approved recording and place the reply back on the original cut. */
function addHeard(draft: ProjectState, part: Part, cues: PlacedSubtitle[]) {
  if (!recognitionParts(draft).some(p => samePart(p, part))) return;
  const before = draft.subtitles?.length ?? 0;
  const placed = cues.flatMap(cue => {
    const start = Math.max(0, cue.at);
    const end = Math.min(cue.at + cue.length, part.length);
    return end > start ? [{ text: cue.text, at: start + part.offset, length: end - start }] : [];
  });
  if (placed.length) addTranscript(draft, part.target, placed);
  return (draft.subtitles?.length ?? 0) - before;
}
