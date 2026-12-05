import type { Card, FilmMusic, ProjectState, SoundClip } from '../../types';
import { filmLength, hasSound } from './sound-clips';

// Background music for the whole film. It is kept as one setting and laid out as sound clips
// when the film plays: repeated end to end while it is shorter than the film, cut at the end.

/** A short fade where the music repeats, so the seam does not click. */
const SEAM = 0.03;
const SHORTEST = 0.5;

export const MUSIC_DEFAULTS = {
  volume: 0.3,
  from: 0,
  fadeIn: 0,
  fadeOut: 1,
  align: 'start',
} as const;

/** Makes a card the film's background music, keeping the settings of the music before it. */
export function setMusic(draft: Pick<ProjectState, 'music' | 'cards'>, cardId: string) {
  const card = draft.cards.find(item => item.id === cardId);
  if (!hasSound(card)) throw new Error('只有音频或视频卡片能做背景音乐');
  draft.music = { ...MUSIC_DEFAULTS, ...draft.music, cardId, from: 0 };
}

const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Background music read from a saved project, or nothing when its card is gone. */
export function restoreMusic(input: unknown, cards: Card[]): FilmMusic | undefined {
  if (!input || typeof input !== 'object') return;
  const raw = input as Partial<FilmMusic>;
  if (typeof raw.cardId !== 'string' || !hasSound(cards.find(card => card.id === raw.cardId)))
    return;
  return {
    cardId: raw.cardId,
    volume: Math.min(1, Math.max(0, finite(raw.volume, MUSIC_DEFAULTS.volume))),
    from: Math.max(0, finite(raw.from, 0)),
    ...(finite(raw.at, 0) > 0 ? { at: finite(raw.at, 0) } : {}),
    fadeIn: Math.max(0, finite(raw.fadeIn, MUSIC_DEFAULTS.fadeIn)),
    fadeOut: Math.max(0, finite(raw.fadeOut, MUSIC_DEFAULTS.fadeOut)),
    align: raw.align === 'end' ? 'end' : 'start',
  };
}

/**
 * The music as clips under a film `film` seconds long, from second `at` of it: pieces of the
 * music from `from` to its end, one after another, the last one cut at the film's end (or, aligned to the end, the first
 * one cut at the film's start). The film fades the music in at its start and out at its end.
 */
export function musicClips(music: FilmMusic, card: Card | undefined, film: number): SoundClip[] {
  const piece = (card?.duration ?? 0) - music.from;
  const start = Math.max(0, music.at ?? 0);
  if (!card || piece < SHORTEST || film - start < SHORTEST) return [];
  const spans: { at: number; length: number; from: number }[] = [];
  if (music.align === 'start') {
    for (let at = start; at < film - 0.01; at += piece)
      spans.push({ at, length: Math.min(piece, film - at), from: music.from });
  } else {
    for (let end = film; end > start + 0.01; end -= piece) {
      const length = Math.min(piece, end - start);
      spans.unshift({ at: end - length, length, from: music.from + piece - length });
    }
  }
  return spans.map((span, index) => ({
    id: `music-${index}`,
    cardId: card.id,
    ...span,
    mode: 'mix' as const,
    volume: music.volume,
    fadeIn: index === 0 ? Math.max(music.fadeIn, SEAM) : SEAM,
    fadeOut: index === spans.length - 1 ? Math.max(music.fadeOut, SEAM) : SEAM,
  }));
}

/** The project's background music as clips under its film. */
export const filmMusicClips = (project: Pick<ProjectState, 'music' | 'cards' | 'sequence'>) =>
  project.music
    ? musicClips(
        project.music,
        project.cards.find(card => card.id === project.music!.cardId),
        filmLength(project.sequence),
      )
    : [];
