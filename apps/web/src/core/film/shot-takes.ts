import type { Card, ProjectState, Shot } from '../../types';
import { MIN_SHOT } from './film-commands';

/** Older generated clips already record the first frame shared by their takes.
 * Trimmed copies also have a sourceId, but are independent media without a generation job. */
export function takeGroup(card: Card): string {
  return card.takeGroupId || (card.job && card.sourceId) || card.id;
}

/** In creation order (cards are appended to the canvas). Only finished media can replace a shot. */
export function shotTakes(cards: Card[], current: Card): Card[] {
  const group = takeGroup(current);
  return cards.filter(
    card =>
      card.kind === current.kind &&
      takeGroup(card) === group &&
      (card.id === current.id ||
        (!card.missingMedia && (!card.job || card.job.status === 'succeeded'))),
  );
}

export function takeTrimError(shot: Shot, card: Card): string | undefined {
  if (card.kind === 'video' && card.duration && (shot.from ?? 0) > card.duration - MIN_SHOT)
    return '这个版本短于镜头的裁剪起点，请先调整起点';
}

/** The shot id anchors its sound and subtitles; its length also fixes the next cut. */
export function switchShotTake(draft: ProjectState, shotId: string, cardId: string) {
  const shot = draft.sequence.find(item => item.id === shotId);
  const current = shot && draft.cards.find(card => card.id === shot.cardId);
  if (!shot || !current || current.id === cardId) return;
  const take = shotTakes(draft.cards, current).find(card => card.id === cardId);
  if (!take) throw new Error('这个镜头版本已不可用');
  const reason = takeTrimError(shot, take);
  if (reason) throw new Error(reason);
  shot.cardId = take.id;
}
