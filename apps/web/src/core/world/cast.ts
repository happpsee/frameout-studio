// A project's place in a world: which world it belongs to, and its cast (the characters, props,
// scenes and styles this episode uses, each in one look). Writing a shot that names a cast member
// brings in that member's pictures and description, so the user never picks references by hand.
import { msg } from '../../i18n';
import type { Card } from '../../types';
import { getMedia } from '../project/media-store';
import { loadLibrary, type AssetLook, type WorldAsset, type WorldLibrary } from './world-library';

export interface CastEntry {
  assetId: string;
  lookId: string;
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

/** Pictures sent per member, and in all: enough for a face from two sides, within model limits. */
const IMAGES_PER_MEMBER = 2;
const MAX_IMAGES = 6;
const VIEW_ORDER = ['正面', '侧面', '背面'];

export function cleanProjectWorld(raw: unknown): ProjectWorld | undefined {
  const value = raw as Partial<ProjectWorld> | null;
  if (!value || typeof value.id !== 'string' || !value.id) return;
  const cast = Array.isArray(value.cast)
    ? value.cast.filter(
        (entry): entry is CastEntry =>
          Boolean(entry) && typeof entry.assetId === 'string' && typeof entry.lookId === 'string',
      )
    : [];
  return { id: value.id, cast };
}

/** The cast as assets and looks; members whose asset or look was since deleted drop out. */
export function castMembers(world: ProjectWorld | undefined, library: WorldLibrary): CastHit[] {
  if (!world) return [];
  return world.cast.flatMap(entry => {
    const asset = library.assets.find(item => item.id === entry.assetId);
    const look = asset?.looks.find(item => item.id === entry.lookId) ?? asset?.looks[0];
    return asset && look ? [{ asset, look }] : [];
  });
}

/**
 * The cast members a text names, by name or alias, in the order they first appear. Longer names
 * are matched first, so "老邓布利多" is not also read as "邓布利多". "@name" of an asset of the same
 * world counts too, even if it is not in the cast yet, in its first look.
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
      [member.asset.name, ...member.asset.aliases].map(name => ({
        member,
        name: member.mentionOnly ? '@' + name : name,
      })),
    )
    .filter(({ name }) => name.replace('@', '').length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  const taken: boolean[] = [];
  const found = new Map<string, { hit: CastHit; at: number }>();
  for (const { member, name } of names) {
    let at = text.indexOf(name);
    while (at >= 0 && taken.slice(at, at + name.length).some(Boolean))
      at = text.indexOf(name, at + 1);
    if (at < 0) continue;
    for (let i = at; i < at + name.length; i++) taken[i] = true;
    const known = found.get(member.asset.id);
    if (!known || at < known.at)
      found.set(member.asset.id, { hit: { asset: member.asset, look: member.look }, at });
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map(({ hit }) => hit);
}

/** The pictures sent for these members, front view first, within the limits above. */
function memberImages(hits: CastHit[]) {
  const picked: { hit: CastHit; mediaId: string }[] = [];
  for (const hit of hits) {
    const images = [...hit.look.images].sort(
      (a, b) => (VIEW_ORDER.indexOf(a.view) + 1 || 9) - (VIEW_ORDER.indexOf(b.view) + 1 || 9),
    );
    for (const image of images.slice(0, IMAGES_PER_MEMBER))
      if (picked.length < MAX_IMAGES) picked.push({ hit, mediaId: image.mediaId });
  }
  return picked;
}

/**
 * The members' pictures as reference cards (the role tells the model what each is for). Their
 * `src` is an object URL: call `release` once they are encoded.
 */
export async function castReferences(hits: CastHit[]) {
  const urls: string[] = [];
  const cards: Card[] = [];
  for (const [index, { hit, mediaId }] of memberImages(hits).entries()) {
    const blob = await getMedia(mediaId);
    if (!blob?.size) continue;
    const src = URL.createObjectURL(blob);
    urls.push(src);
    cards.push({
      id: `cast:${hit.asset.id}:${hit.look.id}:${index}`,
      x: 0,
      y: 0,
      name: hit.asset.name,
      src,
      kind: 'image',
      role: hit.asset.kind,
    });
  }
  return { cards, release: () => urls.forEach(url => URL.revokeObjectURL(url)) };
}

export const isCastReference = (card: Card) => card.id.startsWith('cast:');

/** Who is who, in words, before the shot itself: names, looks and the descriptions kept for them. */
export function withCast(prompt: string, hits: CastHit[], setting = ''): string {
  const lines = hits.map(({ asset, look }) => {
    const parts = [asset.description, look.description].filter(Boolean).join(msg('；', '; '));
    const name = asset.looks.length > 1 ? `${asset.name}（${look.name}）` : asset.name;
    return parts ? `${name}：${parts}` : '';
  });
  const known = lines.filter(Boolean);
  const head = [
    setting.trim() && msg(`世界设定：${setting.trim()}`, `World: ${setting.trim()}`),
    known.length && msg(`出场设定：${known.join('\n')}`, `Cast: ${known.join('\n')}`),
  ].filter(Boolean);
  return head.length ? `${head.join('\n')}\n\n${prompt}` : prompt;
}

/** What a generated card records of the cast it was made with. */
export const castEntries = (hits: CastHit[]): CastEntry[] =>
  hits.map(({ asset, look }) => ({ assetId: asset.id, lookId: look.id }));

/** The cast a prompt names and the world's rules, for one generation; none when anything fails. */
export async function castFor(text: string, world: ProjectWorld | undefined) {
  if (!world) return { hits: [] as CastHit[], setting: '' };
  try {
    const library = await loadLibrary();
    return {
      hits: castInText(text, world, library),
      setting: library.worlds.find(item => item.id === world.id)?.setting ?? '',
    };
  } catch {
    return { hits: [] as CastHit[], setting: '' };
  }
}
