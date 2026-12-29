import type { Card } from '../../types';

export const pending = (card?: Card) => Boolean(card?.job && card.job.status !== 'succeeded');
