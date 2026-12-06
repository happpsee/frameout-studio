// A team's asset library on the 帧外账号 service. Publishing sends a whole asset as a new version;
// versions never change. Pictures go by the SHA-256 of their bytes, so each is sent only once.
import { accountBytes, accountCall } from '../../shell/settings/account';
import { getMedia } from '../project/media-store';
import { markPublished, type AssetKind, type WorldAsset } from '../world/world-library';

export interface TeamImage {
  hash: string;
  view: string;
}
export interface TeamLook {
  id: string;
  name: string;
  description: string;
  images: TeamImage[];
}
/** One version of a team asset, whole. */
export interface TeamAssetContent {
  kind: AssetKind;
  name: string;
  aliases: string[];
  description: string;
  /** The world it was published from, for the reader. */
  world: string;
  looks: TeamLook[];
  /** A character's 豆包语音 voice, shared with the team like its sheets. */
  voice?: string | null;
}
export interface TeamVersion {
  assetId: string;
  number: number;
  content: TeamAssetContent;
  publishedBy: string;
  publishedAt: string;
}

type RawVersion = {
  asset_id: string;
  number: number;
  content: TeamAssetContent;
  published_by: string;
  published_at: string;
};
const version = (raw: RawVersion): TeamVersion => ({
  assetId: raw.asset_id,
  number: raw.number,
  content: raw.content,
  publishedBy: raw.published_by,
  publishedAt: raw.published_at,
});

async function sha256(blob: Blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Each asset of the team at its newest version, newest first. */
export const teamAssets = async (teamId: string) =>
  (await accountCall<{ assets: RawVersion[] }>(`/teams/${teamId}/assets`)).assets.map(version);

/** Every version of one team asset, newest first. */
export const assetVersions = async (teamId: string, assetId: string) =>
  (
    await accountCall<{ versions: RawVersion[] }>(`/teams/${teamId}/assets/${assetId}/versions`)
  ).versions.map(version);

/** A team picture's bytes. */
export const teamPicture = (teamId: string, hash: string) =>
  accountBytes(`/teams/${teamId}/media/${hash}`);

/**
 * Publishes `asset` to the team: a new version of the team asset it was published as before, or a
 * new team asset. Pictures the team does not have yet are uploaded first.
 */
export async function publishAsset(teamId: string, asset: WorldAsset, world: string) {
  const blobs = new Map<string, Blob>();
  const looks: TeamLook[] = [];
  for (const look of asset.looks) {
    const images: TeamImage[] = [];
    for (const image of look.images) {
      const blob = await getMedia(image.mediaId);
      if (!blob) continue;
      const hash = await sha256(blob);
      blobs.set(hash, blob);
      images.push({ hash, view: image.view });
    }
    looks.push({ id: look.id, name: look.name, description: look.description, images });
  }
  const content: TeamAssetContent = {
    kind: asset.kind,
    name: asset.name,
    aliases: asset.aliases,
    description: asset.description,
    world,
    looks,
    voice: asset.voice ?? null,
  };
  const before = asset.publishedTo?.find(link => link.teamId === teamId);
  const send = () =>
    accountCall<RawVersion>(`/teams/${teamId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ asset_id: before?.assetId ?? null, content }),
    });
  let published: RawVersion;
  try {
    published = await send();
  } catch (error) {
    if ((error as { code?: string }).code !== 'MISSING_MEDIA') throw error;
    // The service names the pictures it lacks.
    for (const hash of (error as Error).message.split(','))
      if (blobs.has(hash)) await accountBytes(`/teams/${teamId}/media/${hash}`, blobs.get(hash));
    published = await send();
  }
  const made = version(published);
  await markPublished(asset.id, { teamId, assetId: made.assetId, version: made.number });
  return made;
}
