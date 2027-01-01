// On a self-hosted FRAMEOUT that keeps people's work (GET /api/storage says so), a signed-in
// person's projects, settings and media are stored on the server, not in this browser. The
// sign-in is kept in this browser so a reload stays signed in; signing in or out reloads the
// page, because what it shows changes with it.
import { msg } from '../../i18n';
import { isDesktop, setServerStorage } from '../../platform';
import { queue, STORAGE_REVISION, RELATED_REVISION, relatedProjectFile } from '@frameout/shared';
import {
  hasFailedProjectWrites,
  hasPendingWrites,
  PROJECTS_INDEX_KEY,
  WORLDS_KEY,
  ProjectConflict,
} from './desktop-storage';
import { completeFile } from './complete-file';
import { sameBytes, serverCreate } from './server-create';
import { serverIndex } from './server-index';
const STORAGE_PATH = '/api/storage';
const SESSION_KEY = 'frameout-account-session';
let available = false;

// Keep the account bound to the same sign-in as this tab's project storage.
// Another tab can replace the remembered sign-in while the project index loads.
let connected = '';
export const serverSession = () => connected;
/** True when the open projects are the ones on the server. */
export const usesServerStorage = () => available && Boolean(serverSession());
/** Whether this server would keep a signed-in person's work. */
export const serverKeepsWork = () => available;

function storageFor(token: string, canCreate: boolean) {
  const headers = { authorization: `Bearer ${token}` };
  // Keep revisions inside this login only. A stale draft must never adopt the remote revision
  // just because its write was refused: only reading the files or saving successfully advances it.
  const revisions = new Map<string, string>();
  const conflicts = new Set<string>();
  let saveIndex: ReturnType<typeof serverIndex> | undefined;
  const signedOut = () => {
    if (connected === token) rememberServerSession(null);
  };
  async function send(
    key: string,
    data: ArrayBuffer,
    request: Record<string, string>,
    suffix = '',
  ) {
    const answer = await fetch(`${STORAGE_PATH}/${encodeURIComponent(key)}${suffix}`, {
      method: suffix ? 'POST' : 'PUT',
      headers: { ...headers, 'content-type': 'application/octet-stream', ...request },
      body: data,
    });
    if (answer.status === 401) signedOut();
    return answer;
  }
  async function put(key: string, data: ArrayBuffer, peer?: string) {
    const world = key === WORLDS_KEY;
    const conflict = () =>
      new ProjectConflict(
        world
          ? msg(
              '世界观已在其他窗口或设备更新。请先复制未保存的内容，再刷新页面查看最新版本。',
              'Worlds changed in another window or on another device. Copy unsaved changes, then reload the page.',
            )
          : 'storage 409',
      );
    if (conflicts.has(key)) throw conflict();
    const request: Record<string, string> = {};
    if (world) request[STORAGE_REVISION] = revisions.get(key) ?? 'missing';
    if (peer && (data.byteLength || revisions.has(key))) {
      request[STORAGE_REVISION] = revisions.get(key) ?? 'missing';
      request[RELATED_REVISION] = revisions.get(peer) ?? 'missing';
    }
    const versionedEdit =
      peer && data.byteLength > 0 && (canCreate || revisions.has(key) || revisions.has(peer));
    let answer: Response | undefined;
    try {
      answer = await send(key, data, request);
      if (!answer.ok) throw new Error(`storage ${answer.status}`);
      const revision = answer.headers.get(STORAGE_REVISION);
      if (versionedEdit && !revision) throw new Error('Missing project revision');
      if ((world || peer) && revision) revisions.set(key, revision);
    } catch (error) {
      if ((world || peer) && answer?.status === 409) {
        // An edit already queued in this tab belongs to the same stale view.
        conflicts.add(key);
        if (peer) conflicts.add(peer);
        throw conflict();
      }
      if (!versionedEdit || (answer && !answer.ok && answer.status < 500)) throw error;
      // A lost reply can hide a successful PUT. Check once inside the pair's queue before
      // allowing a fallback or the next edit. Never replace a queued draft or adopt its peer.
      const saved = await readForCache(key, AbortSignal.timeout(15_000)).catch(() => null);
      if (
        !saved?.revision ||
        saved.revision === 'missing' ||
        saved.revision === request[STORAGE_REVISION] ||
        !saved.bytes ||
        !sameBytes(saved.bytes, data)
      )
        throw error;
      saved.accept();
    }
  }
  async function readForCache(key: string, signal?: AbortSignal) {
    const answer = await fetch(`${STORAGE_PATH}/${encodeURIComponent(key)}`, {
      headers,
      cache: 'no-store',
      signal,
    });
    if (answer.status === 401) signedOut();
    if (answer.status !== 404 && !completeFile(answer)) {
      void answer.body?.cancel().catch(() => {});
      throw new Error(answer.ok ? 'Incomplete storage response' : `storage ${answer.status}`);
    }
    const revision = answer.headers.get(STORAGE_REVISION);
    const bytes = answer.status === 404 ? null : await answer.arrayBuffer();
    const snapshot = () => {
      if (!revision) throw new Error('Missing project list revision');
      return {
        revision,
        text: bytes === null ? null : new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      };
    };
    return {
      bytes,
      revision,
      snapshot,
      accept() {
        if (revision && (key === WORLDS_KEY || relatedProjectFile(key)))
          revisions.set(key, revision);
        if (key === PROJECTS_INDEX_KEY && revision)
          saveIndex = serverIndex(
            snapshot(),
            async () => (await readForCache(key)).snapshot(),
            (data, expected) => send(key, data, { [STORAGE_REVISION]: expected }),
            revision => revisions.set(key, revision),
          );
      },
    };
  }
  return {
    readForCache,
    create: serverCreate(canCreate, readForCache, send),
    async purgeProject(key: string) {
      const revision = revisions.get(PROJECTS_INDEX_KEY);
      const peer = relatedProjectFile(key);
      if (!peer || !revision || revision === 'missing') return false;
      const previous = [key, peer].map(file => [file, revisions.get(file)] as const);
      // An older server cannot verify this operation. Never fall back to an empty PUT.
      const answer = await fetch(`${STORAGE_PATH}/${encodeURIComponent(key)}/purge`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { ...headers, [STORAGE_REVISION]: revision },
      });
      if (answer.status === 401) signedOut();
      if ([404, 405, 409].includes(answer.status)) return false;
      if (answer.status !== 204) throw new Error('storage ' + answer.status);
      // A new import can finish while the response travels back.
      for (const [file, before] of previous)
        if (revisions.get(file) === before) revisions.delete(file);
      return true;
    },
    get versionedIndex() {
      return Boolean(saveIndex);
    },
    async read(key: string, signal?: AbortSignal) {
      return (await readForCache(key, signal)).bytes;
    },
    write(key: string, data: ArrayBuffer) {
      if (key === PROJECTS_INDEX_KEY && saveIndex) return saveIndex(data);
      const peer = relatedProjectFile(key);
      if (!peer) return put(key, data);
      // Serialize the two paired PUTs so each sees the latest successful response of its sibling.
      return queue('project-save:' + (key < peer ? key : peer), () => put(key, data, peer));
    },
  };
}

// A failed save can still be the only copy of an edit after switching projects.
function protectUnsavedWork(event: BeforeUnloadEvent) {
  if (hasPendingWrites() || hasFailedProjectWrites()) event.preventDefault();
}

/** Before the first render, in a browser: use the server's storage when it keeps this person's work. */
export async function connectServerStorage(): Promise<void> {
  if (isDesktop()) return;
  const answer = await fetch(STORAGE_PATH, { cache: 'no-store' }).catch(() => null);
  const reply = (await answer?.json().catch(() => null)) as { enabled?: unknown } | null;
  // On a failed probe, silently opening browser projects would show a different library.
  const saved = localStorage.getItem(SESSION_KEY) || '';
  if (saved && (!answer?.ok || typeof reply?.enabled !== 'boolean'))
    throw new Error('Could not determine project storage');
  available = answer?.ok === true && reply?.enabled === true;
  connected = available ? saved : '';
  const canCreate = answer?.headers.get('x-frameout-create') === '1';
  setServerStorage(connected ? storageFor(connected, canCreate) : undefined);
  if (connected) window.addEventListener('beforeunload', protectUnsavedWork);
  else window.removeEventListener('beforeunload', protectUnsavedWork);
}

/** After signing in or out: keep or drop the session here, and reload into the right storage. */
export function rememberServerSession(token: string | null) {
  if (!available || (token ?? '') === connected) return;
  if (token) localStorage.setItem(SESSION_KEY, token);
  else if (localStorage.getItem(SESSION_KEY) === connected) localStorage.removeItem(SESSION_KEY);
  // The open project belongs to the other storage: start from the project list.
  history.replaceState(null, '', '#/projects');
  location.reload();
}
