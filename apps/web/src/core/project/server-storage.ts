// On a self-hosted FRAMEOUT that keeps people's work (GET /api/storage says so), a signed-in
// person's projects, settings and media are stored on the server, not in this browser. The
// sign-in is kept in this browser so a reload stays signed in; signing in or out reloads the
// page, because what it shows changes with it.
import { setServerStorage } from '../../platform';
import { isDesktop } from '../../platform';
import { hasFailedProjectWrites, hasPendingWrites } from './desktop-storage';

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

function storageFor(token: string) {
  const headers = { authorization: `Bearer ${token}` };
  const signedOut = () => {
    if (connected === token) rememberServerSession(null);
  };
  return {
    async read(key: string, signal?: AbortSignal) {
      const answer = await fetch(`${STORAGE_PATH}/${encodeURIComponent(key)}`, {
        headers,
        cache: 'no-store',
        signal,
      });
      if (answer.status === 404) return null;
      if (answer.status === 401) signedOut();
      if (!answer.ok) throw new Error(`storage ${answer.status}`);
      return answer.arrayBuffer();
    },
    async write(key: string, data: ArrayBuffer) {
      const answer = await fetch(`${STORAGE_PATH}/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        body: data,
      });
      if (answer.status === 401) signedOut();
      if (!answer.ok) throw new Error(`storage ${answer.status}`);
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
  setServerStorage(connected ? storageFor(connected) : undefined);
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
