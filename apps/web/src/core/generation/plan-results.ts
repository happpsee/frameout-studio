import type { Card, Shot, Workflow } from '../../types';
import { stepDependencies } from './workflow-inputs';

const finished = (card?: Card): card is Card =>
  Boolean(card && !card.missingMedia && (!card.job || card.job.status === 'succeeded'));

function finalSteps(workflow: Workflow) {
  const intermediates = new Set(workflow.steps.flatMap(stepDependencies));
  return workflow.steps.filter(step => !intermediates.has(step.id));
}

/**
 * The finished final result of each shot, in plan order: the video when the plan made one
 * from the shot's image, otherwise the image. Shots whose final result is unfinished, failed
 * or deleted are left out.
 */
export function planResults(workflow: Workflow, cards: Card[]): Card[] {
  const byId = new Map(cards.map(card => [card.id, card]));
  const results: Card[] = [];
  for (const step of finalSteps(workflow)) {
    const card = byId.get(step.outputCardId ?? '');
    if (finished(card) && !results.includes(card)) results.push(card);
  }
  return results;
}

/** What "全部加入成片" adds: finished results not yet in the sequence, and how many shots it skips. */
export function planShotsToAdd(workflow: Workflow, cards: Card[], sequence: Shot[]) {
  const inSequence = new Set(sequence.map(shot => shot.cardId));
  const results = planResults(workflow, cards);
  const ids = results.filter(card => !inSequence.has(card.id)).map(card => card.id);
  const shots = finalSteps(workflow).length;
  return { results: results.length, ids, skipped: shots - ids.length };
}
