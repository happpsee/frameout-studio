import type { Card, ProjectState, Shot, SoundClip } from '../../types';
import { pending } from '../canvas/pending';
import { soundAt } from './sound-clips';
import { filmMusicClips } from './music';
import { placedSubtitles } from './subtitles';
import type { PlacedSubtitle } from './subtitle-style';

// What the film plays, worked out once and read by the preview and the export alike, so the two
// never decide differently (as BeefTV's canonical render plan does).

export type PlannedShot = {
  /** Present when the picture belongs to a cut in the timeline. */
  shotId?: string;
  card: Card;
  /** Seconds the shot plays. */
  duration: number;
  /** Seconds into the card where it starts. */
  from: number;
  /** Loudness of the card's own sound, 0 to 1. */
  volume: number;
  /** Seconds it comes up from black, and goes down to black; 0 for none. */
  fadeIn: number;
  fadeOut: number;
};
export type PlannedSound = { clip: SoundClip; card: Card };
export type FilmPlan = {
  shots: PlannedShot[];
  sounds: PlannedSound[];
  subtitles: PlacedSubtitle[];
  skipped: number;
};

const playable = (cards: Card[], id: string) => {
  const card = cards.find(item => item.id === id);
  return card && !card.missingMedia && !pending(card) ? card : undefined;
};

/** The shots and sounds that can be played; shots whose media is missing or unfinished are skipped. */
export function filmPlan(
  project: Pick<ProjectState, 'cards' | 'sequence' | 'sounds' | 'music' | 'subtitles'>,
): FilmPlan {
  const sequence: Shot[] = [];
  const shots: PlannedShot[] = [];
  const skipped = new Set<string>();
  for (const shot of project.sequence) {
    const card = playable(project.cards, shot.cardId);
    if (!card) {
      skipped.add(shot.id);
      continue;
    }
    sequence.push(shot);
    shots.push({
      shotId: shot.id,
      card,
      duration: shot.duration,
      from: shot.from ?? 0,
      volume: shot.volume ?? 1,
      fadeIn: shot.fadeIn ?? 0,
      fadeOut: shot.fadeOut ?? 0,
    });
  }
  // Only cues tied to a skipped shot leave with it. Free cues keep their absolute times.
  const keep = ({ follow }: Pick<SoundClip, 'follow'>) => !follow || !skipped.has(follow.shotId);
  const sounds = (project.sounds ?? []).filter(keep).flatMap(clip => {
    const card = playable(project.cards, clip.cardId);
    if (!card) return [];
    // Playback only needs where the clip falls in the film.
    const { follow: _follow, ...placed } = clip;
    return [{ clip: { ...placed, at: soundAt(clip, sequence) }, card }];
  });
  const music = project.music && playable(project.cards, project.music.cardId);
  if (music)
    for (const clip of filmMusicClips({ ...project, sequence })) sounds.push({ clip, card: music });
  return {
    shots,
    sounds,
    subtitles: placedSubtitles({ sequence, subtitles: project.subtitles?.filter(keep) }),
    skipped: project.sequence.length - shots.length,
  };
}

/** A playhead inside a skipped shot lands at the cut to the next playable shot. */
export function playbackTime(sequence: Shot[], shots: PlannedShot[], at: number) {
  if (!at || shots.length === sequence.length) return at;
  const playing = new Set(shots.map(shot => shot.shotId));
  let elapsed = 0;
  let played = 0;
  for (const shot of sequence) {
    if (elapsed >= at) break;
    if (playing.has(shot.id)) played += Math.min(shot.duration, at - elapsed);
    elapsed += shot.duration;
  }
  return played;
}
