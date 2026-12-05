import type { Shot } from '../../types';

export interface ReviewMessage {
  id: string;
  author: string;
  text: string;
  at: number;
}
export interface ShotReview {
  id: string;
  shotId: string;
  messages: ReviewMessage[];
  resolved: boolean;
  statusAt: number;
}

function validMessage(item: ReviewMessage) {
  return (
    item &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.author === 'string' &&
    typeof item.text === 'string' &&
    item.text.trim() &&
    Number.isFinite(item.at)
  );
}

export function readReviews(value: unknown): ShotReview[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: ShotReview[] = [];
  for (const thread of value as ShotReview[]) {
    if (
      !thread ||
      typeof thread.id !== 'string' ||
      !thread.id ||
      seen.has(thread.id) ||
      typeof thread.shotId !== 'string' ||
      typeof thread.resolved !== 'boolean' ||
      !Number.isFinite(thread.statusAt) ||
      !Array.isArray(thread.messages)
    )
      continue;
    const messageIds = new Set<string>();
    const messages = thread.messages
      .filter(item => {
        if (!validMessage(item) || messageIds.has(item.id)) return false;
        messageIds.add(item.id);
        return true;
      })
      .map(({ id, author, text, at }) => ({
        id,
        author: author.slice(0, 80),
        text: text.slice(0, 4000),
        at,
      }));
    if (messages.length) {
      seen.add(thread.id);
      result.push({
        id: thread.id,
        shotId: thread.shotId,
        messages,
        resolved: thread.resolved,
        statusAt: thread.statusAt,
      });
    }
  }
  return result;
}

/** Merge replies by identity, including when two reviewers worked from the same backup. */
export function mergeReviews(current: ShotReview[], incoming: ShotReview[], sequence: Shot[]) {
  const shotIds = new Set(sequence.map(shot => shot.id));
  const result = new Map(current.map(thread => [thread.id, thread]));
  let skipped = 0;
  for (const thread of incoming) {
    const existing = result.get(thread.id);
    if (!shotIds.has(thread.shotId) || (existing && existing.shotId !== thread.shotId)) {
      skipped++;
      continue;
    }
    if (!existing) {
      result.set(thread.id, thread);
      continue;
    }
    const messages = new Map(existing.messages.map(message => [message.id, message]));
    for (const message of thread.messages)
      if (!messages.has(message.id)) messages.set(message.id, message);
    const status = thread.statusAt > existing.statusAt ? thread : existing;
    result.set(thread.id, {
      ...existing,
      resolved: status.resolved,
      statusAt: status.statusAt,
      messages: [...messages.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)),
    });
  }
  return { reviews: [...result.values()], skipped };
}
