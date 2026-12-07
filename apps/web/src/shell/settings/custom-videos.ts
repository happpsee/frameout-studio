// The video services whoever runs the server added with their own manifests, and the user's key
// for each. The server says which there are (GET /api/providers); on the desktop the user runs the
// server, so a manifest can be imported here too.
import {
  currentCatalog,
  manifestSecretId,
  PROVIDERS_PATH,
  setCatalog,
  type Catalog,
  type CustomVideoManifest,
} from '@frameout/shared';
import { msg } from '../../i18n';
import { canRememberKeys, rememberedKey, rememberKey } from './secrets';

/** Keys for this session, by manifest id, when they are not remembered in the keychain. */
const keys = new Map<string, string>();

/** Asks the server where its services are. Without an answer, the official addresses are used. */
export async function loadCatalog() {
  const response = await fetch(PROVIDERS_PATH, { credentials: 'omit' }).catch(() => null);
  const catalog = (await response?.json().catch(() => null)) as Catalog | null;
  if (response?.ok && catalog?.baseUrls && Array.isArray(catalog.videos)) setCatalog(catalog);
}

export const customVideos = () => currentCatalog().videos;
export const findCustomVideo = (id: string) =>
  customVideos().find(video => video.id === id) ?? null;

export const customKeyValue = (id: string) => keys.get(id) || rememberedKey(manifestSecretId(id));
export async function saveCustomKey(id: string, key: string, remember: boolean) {
  keys.set(id, key.trim());
  if (canRememberKeys())
    await rememberKey(manifestSecretId(id), remember && key.trim() ? key.trim() : null);
}

/** Desktop: adds the manifest in the file to the app's folder; the server checks it first. */
export async function importManifest(file: File): Promise<CustomVideoManifest> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await file.text());
  } catch {
    throw new Error(msg('这个文件不是有效的 JSON', 'This file is not valid JSON'));
  }
  const response = await fetch(`${PROVIDERS_PATH}/manifests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(manifest),
    credentials: 'omit',
  });
  const reply = (await response.json().catch(() => null)) as {
    video?: CustomVideoManifest;
    error?: { message?: string };
  } | null;
  if (!response.ok || !reply?.video)
    throw new Error(reply?.error?.message || msg('没能导入清单', 'Could not import the manifest'));
  await loadCatalog();
  return reply.video;
}
