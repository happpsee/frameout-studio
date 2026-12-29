// The operator's gateways and video services: read from the environment when the server starts,
// and told to the page at GET /api/providers. On the desktop, where the user runs the server, the
// page may also add a manifest to the folder (POST /api/providers/manifests).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  ManifestError,
  officialCatalog,
  OFFICIAL_BASE_URLS,
  operatorUrl,
  parseVideoManifest,
  type Catalog,
  type CustomVideoManifest,
  type OfficialProvider,
} from '@frameout/shared';
import type { Settings } from './config.ts';
import { failure, send } from './relay.ts';

/** Why a manifest cannot sit beside the others; null when it can. One with the same id is replaced. */
function clash(videos: readonly CustomVideoManifest[], manifest: CustomVideoManifest) {
  const other = videos.find(
    video => video.id !== manifest.id && video.baseUrl === manifest.baseUrl,
  );
  return other
    ? `视频服务清单有误：baseUrl 和「${other.label}」相同，每个服务要用自己的地址`
    : null;
}

/**
 * Every *.json in the folder, checked; throws naming the file that is wrong. A missing folder has
 * none. `skipBad`: on the desktop a wrong file is left out with a warning, so the app still starts.
 */
function readManifests(directory: string, skipBad: boolean) {
  if (!fs.existsSync(directory)) return [];
  const entries: { file: string; video: CustomVideoManifest }[] = [];
  for (const file of fs
    .readdirSync(directory)
    .filter(name => name.endsWith('.json'))
    .sort()) {
    try {
      const manifest = parseVideoManifest(
        JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')),
      );
      const videos = entries.map(entry => entry.video);
      const problem =
        clash(videos, manifest) ??
        (videos.some(video => video.id === manifest.id)
          ? `id ${manifest.id} 和别的清单重复`
          : null);
      if (problem) throw new ManifestError(problem);
      entries.push({ file, video: manifest });
    } catch (error) {
      const reason = error instanceof SyntaxError ? '不是有效的 JSON' : (error as Error).message;
      const problem = new Error(`${path.join(directory, file)}：${reason}`, { cause: error });
      if (!skipBad) throw problem;
      console.warn(`已跳过视频服务清单 ${problem.message}`);
    }
  }
  return entries;
}

export function loadManifests(directory: string, skipBad = false): CustomVideoManifest[] {
  return readManifests(directory, skipBad).map(entry => entry.video);
}

function saveManifest(directory: string, manifest: CustomVideoManifest) {
  const existing = readManifests(directory, true).find(entry => entry.video.id === manifest.id);
  const file = path.join(directory, existing?.file ?? `${manifest.id}.json`);
  if (!existing && fs.existsSync(file))
    throw new ManifestError('同名清单文件已存在，请使用另一个 id');
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** FRAMEOUT_<PROVIDER>_BASE_URL for each built-in provider, and the manifests in FRAMEOUT_MANIFESTS_DIR. */
export function catalogFromEnv(env: NodeJS.ProcessEnv, skipBadManifests = false): Catalog {
  const catalog = officialCatalog();
  for (const provider of Object.keys(OFFICIAL_BASE_URLS) as OfficialProvider[]) {
    if (provider === 'fal' || provider === 'imagineart') continue;
    const name = `FRAMEOUT_${provider.toUpperCase()}_BASE_URL`;
    if (!env[name]) continue;
    const url = operatorUrl(env[name]);
    if (!url) throw new Error(`${name} 必须是完整的 http(s) 地址，不能带账号、查询参数或 #`);
    catalog.baseUrls[provider] = url;
  }
  if (env.FRAMEOUT_MANIFESTS_DIR)
    catalog.videos = loadManifests(path.resolve(env.FRAMEOUT_MANIFESTS_DIR), skipBadManifests);
  return catalog;
}

const ok = (res: express.Response, value: unknown) =>
  send(res, { status: 200, body: JSON.stringify(value) });

/** Mounted at /api/providers. */
export function providerRoutes(
  settings: Settings,
  forgetKey?: (baseUrl: string) => void,
): express.Router {
  const router = express.Router();
  router.get('/', (_req, res) => ok(res, settings.catalog));
  const directory = settings.manifestsDirectory;
  if (!settings.importManifests || !directory) return router;
  router.post('/manifests', express.json({ limit: '1mb' }), (req, res) => {
    let manifest: CustomVideoManifest;
    try {
      manifest = parseVideoManifest(req.body);
      const problem = clash(settings.catalog.videos, manifest);
      if (problem) throw new ManifestError(problem);
      saveManifest(directory, manifest);
    } catch (error) {
      if (!(error instanceof ManifestError)) throw error;
      return send(res, failure(400, 'INVALID_MANIFEST', error.message));
    }
    // Changed in place: the relay and the task engine hold this same catalog.
    const previous = settings.catalog.videos.find(video => video.id === manifest.id);
    if (
      previous &&
      (previous.baseUrl !== manifest.baseUrl || previous.authScheme !== manifest.authScheme)
    )
      forgetKey?.(previous.baseUrl);
    const videos = settings.catalog.videos.filter(video => video.id !== manifest.id);
    settings.catalog.videos = [...videos, manifest];
    ok(res, { video: manifest });
  });
  return router;
}
