// Where each service is called, as whoever runs the server set it: a gateway in place of a
// built-in provider's official address (FRAMEOUT_<PROVIDER>_BASE_URL), and video services from
// their own manifests (FRAMEOUT_MANIFESTS_DIR). The page learns it from GET /api/providers.
import { OFFICIAL_BASE_URLS, type OfficialProvider } from '../providers.ts';
import type { CustomVideoManifest } from './manifest.ts';

export interface Catalog {
  /** Each built-in provider's address: the operator's gateway, or the official one. */
  baseUrls: Record<OfficialProvider, string>;
  /** Video services from the operator's manifests; each has its own base URL. */
  videos: CustomVideoManifest[];
}

export const officialCatalog = (): Catalog => ({ baseUrls: { ...OFFICIAL_BASE_URLS }, videos: [] });

/** An address the operator wrote: http(s), no account, query or fragment; null when it is not one. */
export function operatorUrl(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  if (url.search || url.hash) return null;
  return url.href.replace(/\/+$/, '');
}

/** Shared by startup and Compose preflight, which cannot read the container's manifest directory. */
export function gatewayCatalog(env: Record<string, string | undefined>): Catalog {
  const catalog = officialCatalog();
  for (const provider of Object.keys(OFFICIAL_BASE_URLS) as OfficialProvider[]) {
    if (provider === 'fal' || provider === 'imagineart') continue;
    const name = `FRAMEOUT_${provider.toUpperCase()}_BASE_URL`;
    if (!env[name]) continue;
    const url = operatorUrl(env[name]);
    if (!url) throw new Error(`${name} 必须是完整的 http(s) 地址，不能带账号、查询参数或 #`);
    catalog.baseUrls[provider] = url;
  }
  return catalog;
}

/** The operator's video service at this base URL, if there is one. */
export function customVideo(catalog: Catalog, baseUrl: unknown): CustomVideoManifest | null {
  const asked = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
  return catalog.videos.find(video => video.baseUrl === asked) ?? null;
}

/** Keep evaluated paths inside the base URL the user approved, including its path prefix. */
export function manifestRequestUrl(baseUrl: string, path: string): string | null {
  if (!path.startsWith('/') || !URL.canParse(baseUrl + path)) return null;
  const base = new URL(baseUrl);
  const target = new URL(baseUrl + path);
  const prefix = base.pathname.replace(/\/$/, '');
  if (target.origin !== base.origin || !target.pathname.startsWith(`${prefix}/`) || target.hash)
    return null;
  return target.href;
}

let current = officialCatalog();
/** In the page: the catalog its server sent. Elsewhere the official one, unless set. */
export const currentCatalog = () => current;
export function setCatalog(catalog: Catalog) {
  current = catalog;
}
