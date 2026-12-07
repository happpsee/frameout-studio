// A video paid from a 帧外账号 is charged when it is made, not when it is sent: the hold made at
// submission waits for the task, and is settled when the task succeeds or given back when it
// fails. The result is seen when the user's app asks about the task; a sweep in the cloud asks
// itself about holds nobody came back for, and gives back holds whose settlement was lost.
// How each service's tasks are named and read comes from its built-in manifest.
import {
  OFFICIAL_BASE_URLS,
  pollPath,
  polledTaskId,
  readTask,
  VIDEO_MANIFESTS,
  type OfficialProvider,
} from '@frameout/shared';
import type { Settings } from './config.ts';
import { relay, type FetchImpl } from './relay.ts';

const manifestOf = (provider: string) =>
  Object.hasOwn(VIDEO_MANIFESTS, provider) ? VIDEO_MANIFESTS[provider] : null;

/** The task a video submission started, as `provider:id`; null when the reply names none. */
export function submittedTask(provider: OfficialProvider, reply: unknown) {
  const manifest = manifestOf(provider);
  const id = manifest && readTask(manifest, reply).taskId;
  return id && /^[\w-]{1,160}$/.test(id) ? `${provider}:${id}` : null;
}

/** The task a query asks about, as `provider:id`, from the query's path. */
export function queriedTask(provider: OfficialProvider, path: string) {
  const manifest = manifestOf(provider);
  const id = manifest && polledTaskId(manifest, path);
  return id ? `${provider}:${id}` : null;
}

/** Whether a task's status says it made the video (true), failed (false), or is still going. */
export function taskOutcome(provider: OfficialProvider, reply: unknown): boolean | null {
  const manifest = manifestOf(provider);
  const status = manifest && readTask(manifest, reply).status;
  return status === 'succeeded' ? true : status === 'failed' ? false : null;
}

export type Backend = (
  method: string,
  path: string,
  o?: { body?: unknown; authorization?: string },
) => Promise<Response>;

/** Tells the account backend a task is over; its hold, if any, is settled or given back. */
export const finishTask = (backend: Backend, task: string, ok: boolean) =>
  backend('POST', `/tasks/finish?task=${encodeURIComponent(task)}`, { body: { ok } });

/** One sweep over every hold open longer than `minutes`, page by page. */
export async function sweepHolds(
  settings: Settings,
  fetchImpl: FetchImpl,
  backend: Backend,
  minutes = 30,
) {
  for (let after = 0; ;) {
    const page = (await (
      await backend('GET', `/holds/stale?minutes=${minutes}&after=${after}`)
    ).json()) as { hold_id: number; task: string | null }[];
    if (!page.length) return;
    for (const hold of page)
      // One hold that cannot be checked now is tried again next time; the rest go on.
      await sweepHold(settings, fetchImpl, backend, hold).catch(() => {});
    after = page.at(-1)!.hold_id;
  }
}

async function sweepHold(
  settings: Settings,
  fetchImpl: FetchImpl,
  backend: Backend,
  hold: { hold_id: number; task: string | null },
) {
  if (!hold.task) {
    // A call whose settlement never arrived: the user is not charged for it.
    await backend('POST', `/holds/${hold.hold_id}/void`);
    return;
  }
  const [provider, id] = hold.task.split(':') as [OfficialProvider, string];
  const key = settings.platformKeys[provider];
  const manifest = manifestOf(provider);
  if (!key || !manifest || !Object.hasOwn(OFFICIAL_BASE_URLS, provider)) return;
  const answer = await relay(
    {
      provider,
      baseUrl: OFFICIAL_BASE_URLS[provider],
      apiKey: key,
      method: 'GET',
      path: pollPath(manifest, id),
    },
    settings,
    fetchImpl,
  );
  let body: unknown = null;
  try {
    body = JSON.parse(answer.body);
  } catch {
    /* Not an answer about the task: ask again next time. */
  }
  // A task the provider no longer knows was not made.
  const ok = answer.status === 404 ? false : taskOutcome(provider, body);
  if (ok !== null) await finishTask(backend, hold.task, ok);
}

/** Sweeps every few minutes while the cloud server runs; returns a stop. */
export function startHoldSweeper(settings: Settings, fetchImpl: FetchImpl, backend: Backend) {
  const timer = setInterval(
    () => void sweepHolds(settings, fetchImpl, backend).catch(() => {}),
    5 * 60_000,
  );
  timer.unref();
  return () => clearInterval(timer);
}
