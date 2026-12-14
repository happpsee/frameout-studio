// The video services whoever runs the server added with their own manifests, and the user's key
// for each. The server says which there are (GET /api/providers); on the desktop the user runs the
// server, so a manifest can be imported here too.
import {
  currentCatalog,
  isSigningKey,
  KLING_JWT_SCHEME,
  manifestSecretId,
  parseVideoManifest,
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

// The prefix is stored beside the key inside the existing encrypted store. An older key that
// has no destination, or whose manifest moved, must be entered again for the current address.
const keyPrefix = (video: CustomVideoManifest) =>
  `v1:${encodeURIComponent(video.baseUrl)}:${encodeURIComponent(video.authScheme)}:`;

export function customKeyValue(video: CustomVideoManifest) {
  const prefix = keyPrefix(video);
  const value = keys.get(video.id) ?? rememberedKey(manifestSecretId(video.id));
  return value.startsWith(prefix) ? value.slice(prefix.length) : '';
}

export async function saveCustomKey(video: CustomVideoManifest, key: string, remember: boolean) {
  const clean = key.trim();
  if (clean.length > 2048 || /[^\x21-\x7e]/.test(clean))
    throw new Error(
      msg(
        'Key 最多 2048 个字符，且只能含可打印的 ASCII 字符',
        'Use up to 2,048 printable ASCII characters for the key',
      ),
    );
  if (clean && video.authScheme === KLING_JWT_SCHEME && !isSigningKey(clean))
    throw new Error(msg('请按 Access Key:Secret Key 格式填写', 'Enter Access Key:Secret Key'));
  const value = clean ? keyPrefix(video) + clean : '';
  if (canRememberKeys())
    await rememberKey(manifestSecretId(video.id), remember && value ? value : null);
  keys.set(video.id, value);
}

/** Preview only: validate the local file before displaying the normalized destination. */
export async function readManifest(file: File) {
  if (file.size > 1024 * 1024)
    throw new Error(msg('清单文件不能超过 1 MiB', 'Manifest files must be 1 MiB or smaller'));
  let manifest: unknown;
  try {
    manifest = JSON.parse(await file.text());
  } catch {
    throw new Error(msg('这个文件不是有效的 JSON', 'This file is not valid JSON'));
  }
  return parseVideoManifest(manifest);
}

/** Desktop: after confirmation, adds the validated manifest to the app's folder. */
export async function importManifest(manifest: CustomVideoManifest): Promise<CustomVideoManifest> {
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
  const catalog = currentCatalog();
  const videos = catalog.videos.filter(video => video.id !== reply.video?.id);
  setCatalog({ ...catalog, videos: [...videos, reply.video] });
  return reply.video;
}
