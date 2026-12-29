import { isVersion, lookVersion } from '../storyboard/input-versions';
// A project's place in a world: which world it belongs to, and its cast (the characters, props,
// scenes and styles this episode uses, each in one look). Writing a shot that names a cast member
// brings in that member's pictures and description, so the user never picks references by hand.
import { IMAGINEART_IMAGE, PROVIDER_CAPABILITIES } from '@frameout/shared';
import { msg } from '../../i18n';
import type { Card, Provider } from '../../types';
import { REFERENCE_ROLES } from '../generation/consistency';
import { getMedia } from '../project/media-store';
import {
  loadLibrary,
  SHEET_VIEWS,
  type AssetLook,
  type WorldAsset,
  type WorldLibrary,
} from './world-library';

export interface CastEntry {
  assetId: string;
  lookId: string;
  /** Only generated cards pin a revision. Project cast choices follow the current look. */
  revision?: number;
}
export interface ProjectWorld {
  id: string;
  cast: CastEntry[];
}
/** A cast member a prompt names, in the look this project uses. */
export interface CastHit {
  asset: WorldAsset;
  look: AssetLook;
}

/** Reference pictures one request takes (the image client's limit). */
export const REQUEST_PICTURES = 10;
/** Sheet pictures sent at most: more than a few makes results less steady, not more. */
const MAX_SHEET = 6;
const PER_MEMBER = 2;

/**
 * How many sheet pictures a request can take beside its `base` references. Video takes pictures
 * only on Ark and never with a first frame; then, like a provider without references, the cast
 * goes in words alone.
 */
export function pictureRoom(o: {
  provider: Provider;
  imageModel?: string;
  video: boolean;
  base: number;
  firstFrame?: boolean;
}) {
  if (!o.video && o.provider === 'imagineart')
    return o.imageModel && o.imageModel !== IMAGINEART_IMAGE.defaultModel
      ? 0
      : Math.max(0, IMAGINEART_IMAGE.maxReferences - o.base);
  const takes = o.video
    ? o.provider === 'ark' && !o.firstFrame
    : PROVIDER_CAPABILITIES[o.provider].references;
  return takes ? Math.max(0, REQUEST_PICTURES - o.base) : 0;
}

export function cleanProjectWorld(raw: unknown): ProjectWorld | undefined {
  const value = raw as Partial<ProjectWorld> | null;
  if (!value || typeof value.id !== 'string' || !value.id) return;
  const cast = Array.isArray(value.cast)
    ? value.cast
        .filter(
          (entry): entry is CastEntry =>
            Boolean(entry) && typeof entry.assetId === 'string' && typeof entry.lookId === 'string',
        )
        .map(({ assetId, lookId, revision }) => ({
          assetId,
          lookId,
          ...(isVersion(revision) && { revision }),
        }))
    : [];
  return { id: value.id, cast };
}

/** These entries as assets and looks; ones whose asset or look was since deleted drop out. */
export function castFromEntries(entries: CastEntry[], library: WorldLibrary): CastHit[] {
  return entries.flatMap(entry => {
    const asset = library.assets.find(item => item.id === entry.assetId);
    const look = asset?.looks.find(item => item.id === entry.lookId) ?? asset?.looks[0];
    return asset && look ? [{ asset, look }] : [];
  });
}

export const castMembers = (world: ProjectWorld | undefined, library: WorldLibrary) =>
  world ? castFromEntries(world.cast, library) : [];

const latin = /[A-Za-z]/;
/** Where `name` first stands in `text` outside `taken`: whole words, any case, for Latin names. */
function findName(text: string, lower: string, name: string, taken: boolean[]) {
  const isLatin = latin.test(name);
  const haystack = isLatin ? lower : text;
  const needle = isLatin ? name.toLowerCase() : name;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    if (taken.slice(at, at + needle.length).some(Boolean)) continue;
    const before = haystack[at - 1] ?? ' ';
    const after = haystack[at + needle.length] ?? ' ';
    if (isLatin && (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after))) continue;
    return at;
  }
  return -1;
}

/**
 * The cast members a text names, by name or alias, in the order they first appear. Longer names
 * are matched first, so "老邓布利多" is not also read as "邓布利多"; Latin names match whole words
 * in any case. "@name" of an asset of the same world counts too, in its first look.
 */
export function castInText(
  text: string,
  world: ProjectWorld | undefined,
  library: WorldLibrary,
): CastHit[] {
  if (!world || !text.trim()) return [];
  const members = castMembers(world, library);
  const inCast = new Set(members.map(member => member.asset.id));
  const mentioned = library.assets
    .filter(asset => asset.worldId === world.id && !inCast.has(asset.id))
    .map(asset => ({ asset, look: asset.looks[0], mentionOnly: true }));
  const names = [...members.map(member => ({ ...member, mentionOnly: false })), ...mentioned]
    .flatMap(member =>
      [member.asset.name, ...member.asset.aliases]
        .filter(Boolean)
        .map(name => ({ member, name: member.mentionOnly ? '@' + name : name })),
    )
    .sort((a, b) => b.name.length - a.name.length);
  const lower = text.toLowerCase();
  const taken: boolean[] = [];
  const found = new Map<string, { hit: CastHit; at: number }>();
  for (const { member, name } of names) {
    const at = findName(text, lower, name, taken);
    if (at < 0) continue;
    for (let i = at; i < at + name.length; i++) taken[i] = true;
    const known = found.get(member.asset.id);
    if (!known || at < known.at)
      found.set(member.asset.id, { hit: { asset: member.asset, look: member.look }, at });
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map(({ hit }) => hit);
}

/** A look's pictures: front, then one with no view named (the main picture), side, back, others. */
const RANK = [SHEET_VIEWS[0], '', ...SHEET_VIEWS.slice(1)];
const ordered = (look: AssetLook) =>
  [...look.images].sort(
    (a, b) => (RANK.indexOf(a.view) + 1 || 9) - (RANK.indexOf(b.view) + 1 || 9),
  );

export interface PicturePlan {
  picked: { hit: CastHit; mediaId: string; view: string }[];
  /** Named members that go without a picture this time (no sheet, or no room left). */
  without: CastHit[];
}

/**
 * Which sheet pictures go, within `room` (what the request has left): first one picture for each
 * member in the order they are named, then a second view for each, so nobody is left out while
 * someone else gets two.
 */
export function planPictures(hits: CastHit[], room: number): PicturePlan {
  const limit = Math.max(0, Math.min(room, MAX_SHEET));
  const picked: PicturePlan['picked'] = [];
  for (let round = 0; round < PER_MEMBER; round++)
    for (const hit of hits) {
      const image = ordered(hit.look)[round];
      if (image && picked.length < limit)
        picked.push({ hit, mediaId: image.mediaId, view: image.view });
    }
  const sent = new Set(picked.map(item => item.hit.asset.id));
  return { picked, without: hits.filter(hit => !sent.has(hit.asset.id)) };
}

const memberName = ({ asset, look }: CastHit) =>
  asset.looks.length > 1 ? `${asset.name}（${look.name}）` : asset.name;

/** Who is who, in words, before the shot: the world's rules, then names, looks and descriptions. */
export function withCast(prompt: string, hits: CastHit[], setting = ''): string {
  const known = hits.flatMap(hit => {
    const parts = [hit.asset.description, hit.look.description].filter(Boolean);
    return parts.length ? [`${memberName(hit)}：${parts.join(msg('；', '; '))}`] : [];
  });
  const head = [
    setting.trim() && msg(`世界设定：${setting.trim()}`, `World: ${setting.trim()}`),
    known.length && msg(`出场设定：${known.join('\n')}`, `Cast: ${known.join('\n')}`),
  ].filter(Boolean);
  return head.length ? `${head.join('\n')}\n\n${prompt}` : prompt;
}

/** Tells the model whose sheet each picture is, numbered from `first` in what is sent. */
export function pictureLines(plan: PicturePlan, first: number): string {
  return plan.picked
    .map(({ hit, view }, index) =>
      msg(
        `参考图 ${first + index}：${memberName(hit)}${view ? `的${view}` : ''}，${REFERENCE_ROLES[hit.asset.kind].guide}`,
        `Reference ${first + index}: ${memberName(hit)}${view ? ` (${view})` : ''}. ${REFERENCE_ROLES[hit.asset.kind].guide}`,
      ),
    )
    .join(msg('；', '; '));
}

/** What a generated card records of the cast it was made with. */
export const castEntries = (hits: CastHit[]): CastEntry[] =>
  hits.map(({ asset, look }) => ({
    assetId: asset.id,
    lookId: look.id,
    revision: lookVersion(asset, look),
  }));

export const isCastReference = (card: Card) => card.id.startsWith('cast:');

/** One generation's cast: who, which pictures go, and how the prompt says it. */
export interface CastRequest {
  hits: CastHit[];
  plan: PicturePlan;
  /** The pictures as reference cards (id `cast:<mediaId>`); `release` frees their addresses. */
  cards: Card[];
  release: () => void;
  /** The prompt with the world, the cast and, after the shot, whose picture each one is. */
  prompt: (text: string, firstPicture: number) => string;
  /** For the generated card. */
  record: { cast?: CastEntry[] };
}

const NONE: CastRequest = {
  hits: [],
  plan: { picked: [], without: [] },
  cards: [],
  release: () => {},
  prompt: text => text,
  record: {},
};

/**
 * Gets a generation's cast ready: the members `entries` lists (a re-run keeps the looks it was
 * made with) or else those the text names, and, when `room` allows pictures, their sheets.
 * Never fails a generation: anything that cannot be read is simply left out.
 */
export async function prepareCast(options: {
  text: string;
  world: ProjectWorld | undefined;
  entries?: CastEntry[];
  /** How many more reference pictures this request can take; 0 for words only. */
  room: number;
}): Promise<CastRequest> {
  const { world } = options;
  if (!world) return NONE;
  let library: WorldLibrary;
  try {
    library = await loadLibrary();
  } catch {
    return NONE;
  }
  const hits = options.entries?.length
    ? castFromEntries(options.entries, library)
    : castInText(options.text, world, library);
  const setting = library.worlds.find(item => item.id === world.id)?.setting ?? '';
  const urls: string[] = [];
  const cards: Card[] = [];
  const planned = planPictures(hits, options.room);
  const sent: PicturePlan['picked'] = [];
  for (const item of planned.picked) {
    const blob = await getMedia(item.mediaId).catch(() => null);
    if (!blob?.size) continue;
    const src = URL.createObjectURL(blob);
    urls.push(src);
    sent.push(item);
    cards.push({
      id: `cast:${item.mediaId}`,
      x: 0,
      y: 0,
      name: item.hit.asset.name,
      src,
      kind: 'image',
    });
  }
  const plan = {
    picked: sent,
    without: hits.filter(hit => !sent.some(item => item.hit.asset.id === hit.asset.id)),
  };
  return {
    hits,
    plan,
    cards,
    release: () => urls.forEach(url => URL.revokeObjectURL(url)),
    prompt: (text, first) => {
      const named = withCast(text, hits, setting);
      const lines = pictureLines(plan, first);
      return lines ? `${named}\n\n${lines}` : named;
    },
    record: hits.length ? { cast: castEntries(hits) } : {},
  };
}
