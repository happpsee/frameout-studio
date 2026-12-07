// 识别台词: every piece of sound in the film, each shot's own and each sound clip, is sent to the
// speech service, and what is said there becomes subtitles at the time it is said.
import type { ProjectState } from '../../types';
import { heardLines } from '../voice/voices';
import { addTranscript, speechTargets, speechWav, type SpeechTarget } from './speech-media';
import type { PlacedSubtitle } from './subtitle-style';

export type Heard = { target: SpeechTarget; cues: PlacedSubtitle[] };

/** What is said in each piece of the film's sound; pieces with no sound are passed over. */
export async function recognizeFilm(
  project: ProjectState,
  progress: (done: number, of: number) => void,
  signal?: AbortSignal,
) {
  const targets = speechTargets(project);
  const heard: Heard[] = [];
  for (const [index, target] of targets.entries()) {
    progress(index, targets.length);
    const wav = await speechWav(target).catch(() => null);
    signal?.throwIfAborted();
    if (wav) heard.push({ target, cues: await heardLines(wav, signal) });
  }
  return heard;
}

/** Puts what was heard on the subtitle lane; returns how many subtitles that made. */
export function addHeard(draft: ProjectState, heard: Heard[]) {
  const before = draft.subtitles?.length ?? 0;
  for (const { target, cues } of heard)
    try {
      if (cues.length) addTranscript(draft, target, cues);
    } catch {
      /* The clip was changed while it was being heard: leave it out. */
    }
  return (draft.subtitles?.length ?? 0) - before;
}
