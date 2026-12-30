import { editWithLookHistory, isVersion } from '../storyboard/input-versions';
// The world library: characters, props, scenes and styles that several projects share, grouped
// by world ("哈利波特宇宙"). Kept once for the whole app, like the local asset shelf; a project
// only records which world it belongs to and who is in its cast (see cast.ts).
import { msg } from '../../i18n';
import { readWorldFile } from './world-file';
import {
  forgetWorldFile,
  loadDesktopKeys,
  UnconfirmedLibrarySave,
  WORLDS_KEY,
} from '../project/desktop-storage';
import { discardUnusedPictures, savePicture } from './world-media';
import { randomId } from '../project/random-id';

export { WORLDS_KEY, UnconfirmedLibrarySave };

/** The same four words as a reference's role, so an asset's images go to the model with that role. */
export type AssetKind = 'character' | 'prop' | 'scene' | 'style';
export const ASSET_KINDS: AssetKind[] = ['character', 'prop', 'scene', 'style'];
export const kindLabel = (kind: AssetKind) =>
  ({
    character: msg('人物', 'Characters'),
    prop: msg('物品', 'Props'),
    scene: msg('场景', 'Scenes'),
    style: msg('风格', 'Styles'),
  })[kind];
/** The sides a character sheet shows; any other picture goes under 其他. */
export const SHEET_VIEWS = ['正面', '侧面', '背面'];

export interface AssetImage {
  mediaId: string;
  /** Which side it shows (正面 / 侧面 / 背面), or '' for any other picture. */
  view: string;
}
/** One version of an asset: young or old, a costume, a season. Generation uses one look at a time. */
export interface AssetLook {
  id: string;
  name: string;
  /** What this look adds to the asset's own description. */
  description: string;
  images: AssetImage[];
  /** For cards saved before generated looks carried a revision. */
  originalVersion?: number;
}
export interface WorldAsset {
  id: string;
  worldId: string;
  kind: AssetKind;
  name: string;
  /** Other names a prompt may use for it ("校长" for 邓布利多). */
  aliases: string[];
  description: string;
  looks: AssetLook[];
  /** A character's 豆包语音 voice, so it sounds the same in every shot and episode. */
  voice?: string;
  createdAt: number;
  /** The team assets this one was published as: the next publish there is a new version. */
  publishedTo?: TeamLink[];
  /** A team asset brought in, fixed at one version until the user switches. */
  fromTeam?: PinnedTeamAsset;
}
export interface PinnedTeamAsset extends TeamLink {
  /** The version it was switched from, to go back to. */
  before?: number;
}
/** A version of an asset in a team's library. */
export interface TeamLink {
  teamId: string;
  assetId: string;
  version: number;
}
export interface World {
  id: string;
  name: string;
  /** Rules of the world every shot keeps to (era, magic, tone). */
  setting: string;
  createdAt: number;
  /** The team whose assets were brought in here, for a team project with no world of its own. */
  teamId?: string;
}
export interface WorldLibrary {
  /** Only set on a partial read. Never written to the library file. */
  damaged?: true;
  worlds: World[];
  assets: WorldAsset[];
}

const MAX_TEXT = 1000;
const text = (value: unknown, max = MAX_TEXT) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export const newLook = (name: string): AssetLook => ({
  id: randomId(),
  name: name.trim() || msg('默认', 'Default'),
  description: '',
  images: [],
});

function cleanLook(raw: unknown): AssetLook | null {
  const look = raw as Partial<AssetLook> | null;
  if (!look || !isId(look.id)) return null;
  const images = Array.isArray(look.images)
    ? look.images.filter(
        (image): image is AssetImage =>
          typeof image?.mediaId === 'string' &&
          /^media-[\w-]+$/.test(image.mediaId) &&
          typeof image.view === 'string',
      )
    : [];
  return {
    id: look.id,
    name: text(look.name, 40),
    description: text(look.description),
    images,
    ...(isVersion(look.originalVersion) && { originalVersion: look.originalVersion }),
  };
}

function cleanAsset(raw: unknown, worlds: Set<string>): WorldAsset | null {
  const asset = raw as Partial<WorldAsset> | null;
  if (!asset || !isId(asset.id) || !isId(asset.worldId) || !worlds.has(asset.worldId)) return null;
  if (!ASSET_KINDS.includes(asset.kind as AssetKind) || !text(asset.name, 40)) return null;
  const looks = (Array.isArray(asset.looks) ? asset.looks : [])
    .map(cleanLook)
    .filter((look): look is AssetLook => Boolean(look));
  return {
    id: asset.id,
    worldId: asset.worldId,
    kind: asset.kind as AssetKind,
    name: text(asset.name, 40),
    aliases: Array.isArray(asset.aliases)
      ? asset.aliases.map(alias => text(alias, 40)).filter(Boolean)
      : [],
    description: text(asset.description),
    looks: looks.length ? looks : [newLook(msg('默认', 'Default'))],
    ...(typeof asset.voice === 'string' && /^[a-z0-9_]{3,80}$/i.test(asset.voice)
      ? { voice: asset.voice }
      : {}),
    createdAt: Number(asset.createdAt) || 0,
    ...(cleanLink(asset.fromTeam) && {
      fromTeam: {
        ...cleanLink(asset.fromTeam)!,
        ...(Number(asset.fromTeam?.before) > 0 && { before: Number(asset.fromTeam?.before) }),
      },
    }),
    ...(Array.isArray(asset.publishedTo) && {
      publishedTo: asset.publishedTo.map(cleanLink).filter((link): link is TeamLink => !!link),
    }),
  };
}

export function cleanLink(raw: unknown): TeamLink | undefined {
  const link = raw as Partial<TeamLink> | null;
  return link && isId(link.teamId) && isId(link.assetId) && Number(link.version) > 0
    ? { teamId: link.teamId, assetId: link.assetId, version: Number(link.version) }
    : undefined;
}

/** Whatever was saved, made safe to use; a damaged index reads as empty rather than failing. */
export function cleanLibrary(raw: unknown): WorldLibrary {
  const value = raw as Partial<WorldLibrary> | null;
  const worlds = (Array.isArray(value?.worlds) ? value.worlds : [])
    .filter(world => world && isId(world.id) && text(world.name, 40))
    .map(world => ({
      id: world.id,
      name: text(world.name, 40),
      setting: text(world.setting),
      createdAt: Number(world.createdAt) || 0,
      ...(isId(world.teamId) && { teamId: world.teamId }),
    }));
  const ids = new Set(worlds.map(world => world.id));
  const assets = (Array.isArray(value?.assets) ? value.assets : [])
    .map(asset => cleanAsset(asset, ids))
    .filter((asset): asset is WorldAsset => Boolean(asset));
  return { worlds, assets };
}

// ---- The store: one copy in memory, saved on every change, watched by the screens that show it.

let library: WorldLibrary | null = null;
let loading: Promise<WorldLibrary> | null = null;
const listeners = new Set<() => void>();

const readSaved = () => readWorldFile(cleanLibrary, false).library;

function settle(next: WorldLibrary) {
  library = next;
  listeners.forEach(listener => listener());
  return next;
}

export function loadLibrary(): Promise<WorldLibrary> {
  if (library) return Promise.resolve(library);
  loading ??= loadDesktopKeys([WORLDS_KEY])
    .then(() => settle(readSaved()))
    .catch((error: unknown) => {
      // Try again next time rather than staying stuck on one failed read.
      loading = null;
      throw error;
    });
  return loading;
}

let problem = '';
/** The last change that could not be saved, for the world page to say until it is dismissed. */
export const problemSnapshot = () => problem;
export function reportProblem(error?: unknown) {
  problem =
    error instanceof Error && error.message
      ? msg(`没能保存：${error.message}`, `Could not save: ${error.message}`)
      : error === undefined
        ? ''
        : msg('没能保存到世界观', 'Could not save to the world');
  listeners.forEach(listener => listener());
}
/** Runs a change from a screen; a failure is said on the world page instead of being lost. */
export const attempt = (change: Promise<unknown>) => void change.catch(reportProblem);

/** For React's useSyncExternalStore: null until loaded. */
export const librarySnapshot = () => library;
export function subscribeLibrary(listener: () => void) {
  listeners.add(listener);
  void loadLibrary().catch(() => {});
  return () => void listeners.delete(listener);
}

// Another tab changed the library: show what it saved.
if (typeof window !== 'undefined')
  window.addEventListener('storage', event => {
    if (event.key === WORLDS_KEY && library) settle(readSaved());
  });

let lastWrite = Promise.resolve();
/**
 * Applies a change to what is saved now and saves it. Changes go one after another, across tabs
 * too, so two windows editing at once both keep their changes.
 */
export function editLibrary(
  change: (draft: WorldLibrary, retire: (image: AssetImage) => void) => void,
): Promise<WorldLibrary> {
  async function commit() {
    await loadLibrary();
    // An inconclusive save invalidates the cached bytes. Read again before editing.
    await loadDesktopKeys([WORLDS_KEY]);
    const { library: draft, orphans, save } = readWorldFile(cleanLibrary, true);
    const removed = new Set<string>();
    editWithLookHistory(draft, next => change(next, image => removed.add(image.mediaId)));
    await save();
    settle(draft);
    if (removed.size) await discardUnusedPictures(removed, [...draft.assets, ...orphans]);
    return draft;
  }
  const write = lastWrite.then(async () =>
    navigator.locks ? await navigator.locks.request(WORLDS_KEY, commit) : await commit(),
  );
  lastWrite = write.then(
    () => {},
    () => {},
  );
  return write;
}

/** Only a damaged, read-only library can be discarded without losing edits. */
export function retryWorldFile() {
  if (!library?.damaged) return;
  forgetWorldFile();
  library = null;
  loading = null;
  listeners.forEach(listener => listener());
}

/** Tests only: forget what is in memory, as if the app had just started. */
export function resetLibraryForTests() {
  library = null;
  loading = null;
}

// ---- Changes the screens make.

export async function createWorld(name: string, setting = ''): Promise<World> {
  const world: World = {
    id: randomId(),
    name: text(name, 40) || msg('未命名世界观', 'Untitled world'),
    setting: text(setting),
    createdAt: Date.now(),
  };
  await editLibrary(draft => void draft.worlds.push(world));
  return world;
}

export function updateWorld(id: string, patch: Partial<Pick<World, 'name' | 'setting'>>) {
  return editLibrary(draft => {
    const world = draft.worlds.find(item => item.id === id);
    if (!world) return;
    if (patch.name !== undefined) world.name = text(patch.name, 40) || world.name;
    if (patch.setting !== undefined) world.setting = text(patch.setting);
  });
}

export async function createAsset(
  worldId: string,
  kind: AssetKind,
  name: string,
  firstImage?: Blob,
): Promise<WorldAsset> {
  const look = newLook(msg('默认', 'Default'));
  // A character's first picture is the front of its sheet; anything else's is just a picture.
  const view = kind === 'character' ? SHEET_VIEWS[0] : '';
  const asset: WorldAsset = {
    id: randomId(),
    worldId,
    kind,
    name: text(name, 40) || msg('未命名', 'Untitled'),
    aliases: [],
    description: '',
    looks: [look],
    createdAt: Date.now(),
  };
  const add = () =>
    editLibrary(draft => {
      if (!draft.worlds.some(world => world.id === worldId))
        throw new Error(msg('目标世界观已不存在', 'The destination world no longer exists.'));
      draft.assets.push(asset);
    });
  if (firstImage)
    await savePicture(firstImage, mediaId => {
      look.images.push({ mediaId, view });
      return add();
    });
  else await add();
  return asset;
}

export function updateAsset(
  id: string,
  patch: Partial<Pick<WorldAsset, 'name' | 'aliases' | 'description' | 'kind' | 'voice'>>,
) {
  return editLibrary(draft => {
    const asset = draft.assets.find(item => item.id === id);
    if (!asset) return;
    if (patch.name !== undefined) asset.name = text(patch.name, 40) || asset.name;
    if (patch.aliases !== undefined)
      asset.aliases = patch.aliases.map(alias => text(alias, 40)).filter(Boolean);
    if (patch.description !== undefined) asset.description = text(patch.description);
    if (patch.kind !== undefined) asset.kind = patch.kind;
    if (patch.voice === '') delete asset.voice;
    else if (patch.voice !== undefined) asset.voice = patch.voice;
  });
}

export async function removeAsset(id: string) {
  await editLibrary((draft, retire) => {
    draft.assets = draft.assets.filter(asset => {
      if (asset.id !== id) return true;
      for (const look of asset.looks) look.images.forEach(retire);
      return false;
    });
  });
}

export async function addLook(assetId: string, name: string): Promise<AssetLook> {
  const look = newLook(name);
  await editLibrary(draft => {
    draft.assets.find(item => item.id === assetId)?.looks.push(look);
  });
  return look;
}

export function updateLook(
  assetId: string,
  lookId: string,
  patch: Partial<Pick<AssetLook, 'name' | 'description'>>,
) {
  return editLibrary(draft => {
    const look = draft.assets.find(item => item.id === assetId)?.looks.find(l => l.id === lookId);
    if (!look) return;
    if (patch.name !== undefined) look.name = text(patch.name, 40) || look.name;
    if (patch.description !== undefined) look.description = text(patch.description);
  });
}

/** Puts a picture on a look, in place of the one it had for that view, if any. */
export async function setLookImage(assetId: string, lookId: string, view: string, image: Blob) {
  await savePicture(image, mediaId =>
    editLibrary((draft, retire) => {
      const look = draft.assets.find(item => item.id === assetId)?.looks.find(l => l.id === lookId);
      if (!look) throw new Error(msg('目标造型已不存在', 'The destination look no longer exists.'));
      const index = view ? look.images.findIndex(item => item.view === view) : -1;
      if (index >= 0) {
        retire(look.images[index]);
        look.images[index] = { mediaId, view };
      } else look.images.push({ mediaId, view });
    }),
  );
}

/** Records that this asset is now `link.version` of a team asset. */
export function markPublished(assetId: string, link: TeamLink) {
  return editLibrary(draft => {
    const asset = draft.assets.find(item => item.id === assetId);
    if (!asset) return;
    const others = (asset.publishedTo ?? []).filter(item => item.teamId !== link.teamId);
    asset.publishedTo = [...others, link];
  });
}
