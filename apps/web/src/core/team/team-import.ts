// Bringing a team asset into the user's own world. The copy is fixed at the version brought in:
// a new team version changes nothing until the user compares and switches, and a switch can be
// undone. Keeping it as one's own ends the link. Look ids come from the team, so the cast's
// choice of look survives a switch.
import { discardImportedMedia, putMedia } from '../project/media-store';
import { randomId } from '../project/random-id';
import {
  createWorld,
  editLibrary,
  loadLibrary,
  type AssetLook,
  type World,
  type WorldAsset,
} from '../world/world-library';
import { teamPicture, type TeamAssetContent, type TeamVersion } from './team-library';
import type { Team } from './teams';

async function download(teamId: string, content: TeamAssetContent): Promise<AssetLook[]> {
  return Promise.all(
    content.looks.map(async look => ({
      id: look.id,
      name: look.name,
      description: look.description,
      images: await Promise.all(
        look.images.map(async image => ({
          mediaId: await putMedia(await teamPicture(teamId, image.hash)),
          view: image.view,
        })),
      ),
    })),
  );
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
  const here = (await loadLibrary()).assets.find(
    asset =>
      asset.worldId === worldId &&
      asset.fromTeam?.teamId === teamId &&
      asset.fromTeam.assetId === version.assetId,
  );
  if (here) return here;
  const asset: WorldAsset = {
    id: randomId(),
    worldId,
    ...fields(version.content),
    looks: await download(teamId, version.content),
    createdAt: Date.now(),
    fromTeam: { teamId, assetId: version.assetId, version: version.number },
  };
  await editLibrary(draft => void draft.assets.push(asset));
  return asset;
}

/** Makes the copy that version; the one it was can be gone back to. */
export async function switchTeamVersion(assetId: string, version: TeamVersion) {
  const asset = (await loadLibrary()).assets.find(item => item.id === assetId);
  if (!asset?.fromTeam) return;
  const looks = await download(asset.fromTeam.teamId, version.content);
  const old = asset.looks.flatMap(look => look.images.map(image => image.mediaId));
  await editLibrary(draft => {
    const target = draft.assets.find(item => item.id === assetId);
    if (!target?.fromTeam) return;
    Object.assign(target, fields(version.content), { looks });
    target.fromTeam = {
      ...target.fromTeam,
      version: version.number,
      before: target.fromTeam.version,
    };
  });
  for (const id of old) await discardImportedMedia(id).catch(() => {});
}

/** The copy becomes the user's own: editable, and no longer told of team versions. */
export const keepAsOwn = (assetId: string) =>
  editLibrary(draft => {
    const asset = draft.assets.find(item => item.id === assetId);
    if (asset) delete asset.fromTeam;
  });
