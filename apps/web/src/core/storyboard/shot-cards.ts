// What an AI breakdown leaves behind once the user confirms it: the people kept in the world (new
// assets, or other names of ones it has), the episode's cast, and one empty shot card per shot on
// the canvas beside the script, each waiting to be generated.
import { readDirections, shotText, type Directions } from './shot-directions';
import { msg } from '../../i18n';
import type { Card, Note, ProjectState } from '../../types';
import { CARD_HEIGHT } from '../canvas/canvas-camera';
import { freeSpot, STEP_X } from '../canvas/canvas-layout';
import { draftCard, DRAFT_LABEL } from '../canvas/card-links';
import { NOTE_WIDTH } from '../canvas/notes';
import type { CastEntry } from '../world/cast';
import { createAsset, loadLibrary, updateAsset } from '../world/world-library';
import type { AiPerson, AiShot } from './breakdown-ai';

export interface StoryboardShot extends Partial<Directions> {
  manual?: boolean;
  seconds: number;
  framing: string;
  motion: string;
  dialogue: string;
}

export function cleanStoryboard(raw: unknown): StoryboardShot | undefined {
  const value = raw as Partial<StoryboardShot> | null;
  if (!value || typeof value !== 'object') return;
  const str = (item: unknown, max: number) =>
    typeof item === 'string' ? item.trim().slice(0, max) : '';
  const seconds = Math.round(Number(value.seconds));
  return {
    seconds: seconds >= 1 && seconds <= 30 ? seconds : 5,
    ...readDirections(value),
    ...(value.manual === true && { manual: true }),
    dialogue: str(value.dialogue, 300),
  };
}

/** What becomes of one person the script names. */
export type Decision = { kind: 'asset'; assetId: string } | { kind: 'new' } | { kind: 'ignore' };

/** Ones the world has stay theirs; a new character joins it; a new prop or place is left out. */
export const firstDecision = (person: AiPerson): Decision =>
  person.assetId
    ? { kind: 'asset', assetId: person.assetId }
    : person.kind === 'character'
      ? { kind: 'new' }
      : { kind: 'ignore' };

/**
 * Keeps the people in the world: a new asset for each new one, and every other name the script
 * uses for one it has as that asset's alias, so later shots that say it bring in its sheet.
 * Returns the cast entries of everyone kept.
 */
export async function keepPeople(
  worldId: string,
  people: AiPerson[],
  decisions: Decision[],
): Promise<CastEntry[]> {
  const entries: CastEntry[] = [];
  for (const [index, person] of people.entries()) {
    const decision = decisions[index] ?? firstDecision(person);
    if (decision.kind === 'ignore') continue;
    if (decision.kind === 'new') {
      const asset = await createAsset(worldId, person.kind, person.name);
      await updateAsset(asset.id, { aliases: person.aliases, description: person.description });
      entries.push({ assetId: asset.id, lookId: asset.looks[0].id });
      continue;
    }
    const asset = (await loadLibrary()).assets.find(item => item.id === decision.assetId);
    if (!asset) continue;
    const names = [person.name, ...person.aliases].filter(
      name => name !== asset.name && !asset.aliases.includes(name),
    );
    if (names.length) await updateAsset(asset.id, { aliases: [...asset.aliases, ...names] });
    entries.push({ assetId: asset.id, lookId: asset.looks[0].id });
  }
  return entries;
}

const COLUMNS = 3;
/** Below each shot, room for its video: rows of pictures and their videos take turns. */
const VIDEO_GAP = 30;
const STEP_Y = 2 * (CARD_HEIGHT + VIDEO_GAP) + 30;

/** Where a shot's video goes: under its picture. */
export const shotVideoSpot = (source: Card, cards: Card[]) =>
  freeSpot(cards, { x: source.x, y: source.y + CARD_HEIGHT + VIDEO_GAP });

/** A shot's video is named after it. */
export const shotVideoName = (source: Card | undefined, text: string) =>
  source?.storyboard
    ? `${source.name}${msg(' · 视频', ' · Video')}`
    : text.slice(0, 18) + msg(' · 视频', ' · Video');

/** Where the shots go: columns to the right of the script, below anything already there. */
function grid(cards: Card[], note: Note, count: number) {
  const at = (origin: { x: number; y: number }, index: number) => ({
    x: origin.x + (index % COLUMNS) * STEP_X,
    y: origin.y + Math.floor(index / COLUMNS) * STEP_Y,
  });
  const origin = { x: note.x + NOTE_WIDTH + 90, y: note.y };
  const free = (spot: { x: number; y: number }) => {
    const found = freeSpot(cards, spot);
    return found.x === spot.x && found.y === spot.y;
  };
  for (let tries = 0; tries < 50; tries++) {
    const spots = Array.from({ length: count }, (_, index) => at(origin, index));
    if (spots.every(free)) return spots;
    origin.y += STEP_Y;
  }
  return Array.from({ length: count }, (_, index) => at(origin, index));
}

/** The episode's cast gains everyone kept, in the look it already uses for those it has. */
export function joinCast(draft: ProjectState, worldId: string, entries: CastEntry[]) {
  draft.world ??= { id: worldId, cast: [] };
  if (draft.world.id !== worldId) return;
  for (const entry of entries)
    if (!draft.world.cast.some(item => item.assetId === entry.assetId))
      draft.world.cast.push(entry);
}

/** One empty card per shot, numbered, beside the script; returns their ids in order. */
export function placeShots(draft: ProjectState, note: Note, shots: AiShot[]): string[] {
  const spots = grid(draft.cards, note, shots.length);
  const cards = shots.map((shot, index): Card => {
    const { referenceIds: _none, ...card } = draftCard('', spots[index]);
    return {
      ...card,
      name: msg(`镜头 ${index + 1}`, `Shot ${index + 1}`),
      prompt: shot.prompt,
      noteId: note.id,
      storyboard: {
        seconds: shot.seconds,
        ...readDirections(shot),
        dialogue: shot.dialogue,
      },
    };
  });
  draft.cards.push(...cards);
  return cards.map(card => card.id);
}

/** Shot cards still waiting to be generated, in reading order. */
export function waitingShots(cards: Card[]) {
  const pending = new Set(
    cards.flatMap(({ job }) =>
      job?.engine && job.grid && ['queued', 'running', 'submitting'].includes(job.status)
        ? job.grid.cells.map(cell => cell.id)
        : [],
    ),
  );
  return cards
    .filter(
      card =>
        !pending.has(card.id) &&
        card.label === DRAFT_LABEL &&
        card.storyboard &&
        shotText(card.prompt ?? '', card.storyboard, 'image'),
    )
    .sort((a, b) => a.y - b.y || a.x - b.x);
}
