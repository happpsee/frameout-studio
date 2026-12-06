// 台词配音: each storyboard shot in the film says its line in the speaker's own voice. A speaker's
// voice is kept with the character in the world library, so every shot and every episode sounds
// the same; a speaker who is not in the library keeps theirs in the project. The line is laid
// under its shot and follows it, in place of the video's own sound while it is spoken.
import { msg } from '../../i18n';
import type { ProjectState } from '../../types';
import { addSound, shotStarts } from '../film/sound-clips';
import { filmLines, spokenLine } from '../storyboard/shot-subtitles';
import type { ProjectWorld } from '../world/cast';
import type { WorldAsset, WorldLibrary } from '../world/world-library';
import { NARRATOR_VOICE, VOICES, type VoiceGroup } from './voices';

export const NARRATOR = msg('旁白', 'Narrator');

/** Who says the line: "老周：东西带来了？" → 老周; a line with no name is the narrator's. */
export function speakerOf(dialogue: string) {
  return dialogue.match(/^\s*([^：:“"「]{1,12})[：:]/)?.[1].trim() || NARRATOR;
}

/** The film's shots whose line has not been read aloud yet. */
export function linesToDub(project: ProjectState) {
  const dubbed = new Set(
    (project.sounds ?? []).filter(clip => clip.line).map(clip => clip.follow?.shotId),
  );
  return filmLines(project).flatMap(({ shot, dialogue }) => {
    const line = spokenLine(dialogue);
    return line && !dubbed.has(shot.id) ? [{ shot, line, speaker: speakerOf(dialogue) }] : [];
  });
}

/** The world's character a speaker is, by name or another name. */
export function characterOf(
  speaker: string,
  world: ProjectWorld | undefined,
  library: WorldLibrary | null,
) {
  if (!world || !library) return undefined;
  return library.assets.find(
    asset =>
      asset.worldId === world.id &&
      asset.kind === 'character' &&
      (asset.name === speaker || asset.aliases.includes(speaker)),
  );
}

/** A guess from the name and description, for a voice to start from. */
function guessGroup(speaker: string, asset?: WorldAsset): VoiceGroup {
  if (speaker === NARRATOR) return 'narrator';
  const text = speaker + (asset?.description ?? '');
  if (/孩|童|娃|宝宝|奶奶|婆婆|爷爷/.test(text)) return 'other';
  if (/女|妈|姐|妹|娘|婆|她|姑|嫂|妃|后/.test(text)) return 'female';
  return 'male';
}

/**
 * Each speaker's voice: the one they keep, or a first guess that differs from the others' so the
 * cast can be told apart. The user checks and changes them before anything is read.
 */
export function startingVoices(
  speakers: string[],
  project: ProjectState,
  library: WorldLibrary | null,
): Record<string, string> {
  const chosen: Record<string, string> = {};
  const kept = (speaker: string) => {
    const asset = characterOf(speaker, project.world, library);
    return asset?.voice ?? project.voices?.[speaker];
  };
  for (const speaker of speakers) {
    const voice = kept(speaker);
    if (voice) chosen[speaker] = voice;
  }
  const used = new Set(Object.values(chosen));
  for (const speaker of speakers) {
    if (chosen[speaker]) continue;
    const group = guessGroup(speaker, characterOf(speaker, project.world, library));
    const pick =
      VOICES.find(voice => voice.group === group && !used.has(voice.id)) ??
      VOICES.find(voice => voice.group === group)!;
    chosen[speaker] = speaker === NARRATOR && !used.has(NARRATOR_VOICE) ? NARRATOR_VOICE : pick.id;
    used.add(chosen[speaker]);
  }
  return chosen;
}

/**
 * Lays a read line under its shot: a moment into the shot, as its subtitle is, for as long as it
 * runs or the shot lasts, in place of the video's own sound. The shot's subtitle is moved to match.
 */
export function placeLine(draft: ProjectState, cardId: string, seconds: number, shotId: string) {
  const card = draft.cards.find(item => item.id === cardId);
  const shot = draft.sequence.find(item => item.id === shotId);
  if (!card || !shot) return;
  card.duration = seconds;
  card.label = msg('台词配音', 'Line');
  // A line read again replaces the one before.
  draft.sounds = (draft.sounds ?? []).filter(
    clip => !(clip.line && clip.follow?.shotId === shotId),
  );
  const id = addSound(draft, card);
  const clip = draft.sounds.find(item => item.id === id);
  if (!clip) return;
  const lead = Math.min(0.3, shot.duration / 10);
  const length = Math.max(0.1, Math.min(seconds, shot.duration - lead));
  const start = shotStarts(draft.sequence).get(shot.id) ?? 0;
  Object.assign(clip, {
    at: start + lead,
    length: Math.round(length * 100) / 100,
    mode: 'replace',
    line: true,
    follow: { shotId, time: (shot.from ?? 0) + lead },
  });
  const subtitle = draft.subtitles?.find(item => item.follow?.shotId === shotId);
  if (subtitle)
    Object.assign(subtitle, { at: clip.at, length: clip.length, follow: { ...clip.follow } });
}
