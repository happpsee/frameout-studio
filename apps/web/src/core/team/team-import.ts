// Bringing a team asset into the user's own world. The copy is fixed at the version brought in:
// a new team version changes nothing until the user compares and switches, and a switch can be
// undone. Keeping it as one's own ends the link. Look ids come from the team, so the cast's
// choice of look survives a switch.
import { msg } from '../../i18n';
import { discardImportedMedia, putMedia } from '../project/media-store';
import { randomId } from '../project/random-id';
import {
  UnconfirmedLibrarySave,
  createWorld,
  editLibrary,
  loadLibrary,
  type AssetLook,
  type World,
  type WorldAsset,
  type WorldLibrary,
} from '../world/world-library';
import { teamPicture, type TeamAssetContent, type TeamVersion } from './team-library';
import type { Team } from './teams';

// A failed picture must not start rollback while a sibling can still write a new file.
async function collect<T>(tasks: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(tasks);
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

async function download(
  teamId: string,
  content: TeamAssetContent,
  fresh: string[],
): Promise<AssetLook[]> {
  return collect(
    content.looks.map(async look => ({
      id: look.id,
      name: look.name,
      description: look.description,
      images: await collect(
        look.images.map(async image => {
          const picture = await teamPicture(teamId, image.hash);
          const mediaId = await putMedia(picture, id => fresh.push(id));
          fresh.push(mediaId);
          return { mediaId, view: image.view };
        }),
      ),
    })),
  );
}

/** The change returns the looks it replaced, or nothing to skip writing a stale draft. */
async function installPictures(
  teamId: string,
  content: TeamAssetContent,
  change: (draft: WorldLibrary, looks: AssetLook[]) => AssetLook[] | undefined,
) {
  const fresh: string[] = [];
  const skipped = Symbol();
  let replaced: AssetLook[] | undefined;
  try {
    const looks = await download(teamId, content, fresh);
    await editLibrary(draft => {
      replaced = change(draft, looks);
      if (!replaced) throw skipped;
    });
  } catch (error) {
    // A lost acknowledgement can mean the library already references the new files.
    if (replaced && error instanceof UnconfirmedLibrarySave) throw error;
    await Promise.allSettled(fresh.map(discardImportedMedia));
    if (error !== skipped) throw error;
    return;
  }
  for (const look of replaced ?? [])
    for (const image of look.images) await discardImportedMedia(image.mediaId).catch(() => {});
}

const fields = (content: TeamAssetContent) => ({
  kind: content.kind,
  name: content.name,
  aliases: content.aliases,
  description: content.description,
  // A version without a voice clears the one the copy had.
  voice: content.voice ?? undefined,
});

/** The world a team project's imports go to when the project has none: one per team. */
export async function teamWorld(team: Team): Promise<World> {
  const found = (await loadLibrary()).worlds.find(world => world.teamId === team.id);
  if (found) return found;
  const world = await createWorld(team.name);
  await editLibrary(draft => {
    const made = draft.worlds.find(item => item.id === world.id);
    if (made) made.teamId = team.id;
  });
  return { ...world, teamId: team.id };
}

/** The local copy of a team asset in this world, brought in now if it is not there yet. */
export async function importTeamAsset(
  teamId: string,
  version: TeamVersion,
  worldId: string,
): Promise<WorldAsset> {
  const matches = (asset: WorldAsset) =>
    asset.worldId === worldId &&
    asset.fromTeam?.teamId === teamId &&
    asset.fromTeam.assetId === version.assetId;
  const here = (await loadLibrary()).assets.find(matches);
  if (here) return here;
  let asset!: WorldAsset;
  await installPictures(teamId, version.content, (draft, looks) => {
    if (!draft.worlds.some(world => world.id === worldId))
      throw new Error(msg('目标世界观已不存在', 'The destination world no longer exists.'));
    // Another import might have won the race while we downloaded the pictures.
    const existing = draft.assets.find(matches);
    if (existing) {
      asset = existing;
      return;
    }
    asset = {
      id: randomId(),
      worldId,
      ...fields(version.content),
      looks,
      createdAt: Date.now(),
      fromTeam: { teamId, assetId: version.assetId, version: version.number },
    };
    draft.assets.push(asset);
    return [];
  });
  return asset;
}

/** Makes the copy that version; the one it was can be gone back to. */
export async function switchTeamVersion(assetId: string, version: TeamVersion) {
  const asset = (await loadLibrary()).assets.find(item => item.id === assetId);
  const pinned = asset?.fromTeam;
  if (!pinned || pinned.assetId !== version.assetId || pinned.version === version.number) return;
  await installPictures(pinned.teamId, version.content, (draft, looks) => {
    const target = draft.assets.find(item => item.id === assetId);
    if (
      !target?.fromTeam ||
      target.fromTeam.teamId !== pinned.teamId ||
      target.fromTeam.assetId !== pinned.assetId ||
      target.fromTeam.version !== pinned.version ||
      target.fromTeam.before !== pinned.before
    )
      return;
    const replaced = target.looks;
    Object.assign(target, fields(version.content), { looks });
    target.fromTeam = {
      ...target.fromTeam,
      version: version.number,
      before: target.fromTeam.version,
    };
    return replaced;
  });
}

/** The copy becomes the user's own: editable, and no longer told of team versions. */
export const keepAsOwn = (assetId: string) =>
  editLibrary(draft => {
    const asset = draft.assets.find(item => item.id === assetId);
    if (asset) delete asset.fromTeam;
  });
