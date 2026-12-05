import type { Card, ProjectState } from '../../types';
import { estimateCost } from './pricing';

export interface UsageEntry {
  id: string;
  at: number;
  provider: string;
  model: string;
  kind: 'image' | 'video';
  state: 'finished' | 'failed';
  yuan: number | null;
}

export function readUsage(input: unknown): UsageEntry[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter(
      (entry: UsageEntry) =>
        entry &&
        typeof entry.id === 'string' &&
        Number.isFinite(entry.at) &&
        typeof entry.provider === 'string' &&
        typeof entry.model === 'string' &&
        ['image', 'video'].includes(entry.kind) &&
        ['finished', 'failed'].includes(entry.state) &&
        (entry.yuan === null || (Number.isFinite(entry.yuan) && entry.yuan >= 0)),
    )
    .map(({ id, at, provider, model, kind, state, yuan }) => ({
      id,
      at,
      provider,
      model,
      kind,
      state,
      yuan,
    }));
}

function usageOf(card: Card, fallbackTime: number): UsageEntry | undefined {
  if (!card.provider || card.kind === 'audio') return;
  const status = card.job?.status;
  const failed = status && ['failed', 'rejected', 'cancelled'].includes(status);
  if (!failed && !(status === 'succeeded' || (!card.job && card.generatedAt))) return;
  const kind = card.kind === 'video' || card.sourceId !== undefined ? 'video' : 'image';
  const config = card.job?.config ?? card.generationConfig;
  const model =
    card.model || (kind === 'image' ? config?.imageModel : config?.videoModel) || '未记录';
  const date = card.generatedAt ? Date.parse(card.generatedAt) : NaN;
  return {
    id: card.id,
    at: Number.isFinite(date) ? date : fallbackTime,
    provider: card.provider,
    model,
    kind,
    state: failed ? 'failed' : 'finished',
    yuan: failed ? null : estimateCost({ ...card, missingMedia: false }),
  };
}

/** Backups can describe the same attempt before and after it acquired a result, price or completion date. */
function reconcileUsage(previous: UsageEntry, incoming: UsageEntry): UsageEntry {
  if (previous.state !== incoming.state) return previous.state === 'finished' ? previous : incoming;
  const time = (entry: UsageEntry) => (entry.at > 0 ? entry.at : Infinity);
  const previousTime = time(previous);
  const incomingTime = time(incoming);
  // The price and timestamp can come from different copies. Combine them independently so
  // restoring a third copy cannot change the total through traversal order alone.
  const previousPrice = previous.yuan ?? -1;
  const incomingPrice = incoming.yuan ?? -1;
  const preferred =
    incomingPrice > previousPrice ||
    (incomingPrice === previousPrice && incomingTime < previousTime)
      ? incoming
      : previous;
  const at = Math.min(previousTime, incomingTime);
  return Number.isFinite(at) && preferred.at !== at ? { ...preferred, at } : preferred;
}

export function mergeUsage(entries: UsageEntry[]): UsageEntry[] {
  const seen = new Map<string, UsageEntry>();
  for (const entry of entries) {
    const existing = seen.get(entry.id);
    seen.set(entry.id, existing ? reconcileUsage(existing, entry) : entry);
  }
  return [...seen.values()];
}

/** Kept outside undo and timeline checkpoints. Removing a generated card keeps its historical entry. */
export function collectUsage(history: UsageEntry[] | undefined, cards: Card[], now: number) {
  const byId = new Map(history?.map(entry => [entry.id, entry]));
  let changed = false;
  for (const card of cards) {
    const existing = byId.get(card.id);
    if (existing?.state === 'finished' && existing.yuan !== null && existing.at > 0) continue;
    const entry = usageOf(card, existing?.at ?? now);
    if (!entry) continue;
    // Once this project recorded a price, newly available dating information updates only its date.
    if (existing?.state === 'finished' && existing.yuan !== null) {
      if (entry.state === 'finished' && entry.at > 0) {
        byId.set(existing.id, { ...existing, at: entry.at });
        changed = true;
      }
      continue;
    }
    const reconciled = existing ? reconcileUsage(existing, entry) : entry;
    if (reconciled !== existing) {
      byId.set(entry.id, reconciled);
      changed = true;
    }
  }
  return changed ? [...byId.values()] : history;
}

export function withUsage(next: ProjectState, previous: ProjectState): ProjectState {
  if (next.cards === previous.cards) return next;
  const entries = collectUsage(previous.usage, next.cards, Date.now());
  return entries === next.usage ? next : { ...next, usage: entries };
}
