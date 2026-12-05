// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { Card } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { createWorkflow } from './workflow';
import { bindBudgetReferences, inspectBatch, failedBatchSteps } from './batch-check';
import { withUsage } from './usage-history';
import { mergeReviews, readReviews, type ShotReview } from '../film/reviews';
import { reviewPage } from '../film/ReviewPackage';

const image: Card = {
  id: 'frame',
  name: 'private-card',
  x: 0,
  y: 0,
  kind: 'image',
  src: 'https://example.test/private.png',
  provider: 'ark',
  prompt: 'private prompt',
  generatedAt: '2026-11-01T00:00:00Z',
  size: '1K',
};
const cut = { id: 's1', cardId: 'frame', duration: 1.25 };
const base = () => ({ ...initialState(), cards: [image], sequence: [cut] });
const config = defaults('ark');

describe('production records', () => {
  it('holds a capped batch’s existing image references through reload and stops if a locked input disappears', () => {
    const project = { ...base(), consistency: { notes: '', references: [image.id] } };
    const run = createWorkflow('a\nb', false, config);
    run.steps[1].inputs = [];
    expect(bindBudgetReferences(run, project)).toBe(run);
    run.budgetYuan = 2;
    const fixed = bindBudgetReferences(run, project);
    const restored = restoreProject(serializeProject({ ...project, workflow: fixed })).workflow!;
    expect(restored.steps.map(s => s.inputs)).toEqual([
      [{ source: 'card', id: image.id, role: 'reference' }],
      [],
    ]);
    expect(inspectBatch(restored, { ...project, cards: [] }).issues).toContainEqual(
      expect.stringContaining('缺失'),
    );
  });
  it('shows missing inputs and downstream shots, and caps only the remaining submissions', () => {
    const run = createWorkflow('a\nb', true, config);
    run.steps[0].inputs = [{ source: 'card', id: 'absent', role: 'reference' }];
    const checked = inspectBatch(run, base());
    expect(checked.issues).toEqual([expect.stringContaining('输入素材缺失')]);
    expect(checked.waiting).toEqual([expect.stringContaining('第 2 步')]);
    run.steps[0].inputs = [];
    run.steps[0].status = 'succeeded';
    run.steps[0].outputCardId = image.id;
    const priced = inspectBatch(run, base());
    expect(priced.pending).toBe(3);
    run.budgetYuan = priced.known;
    expect(inspectBatch(run, base()).issues).toEqual([]);
    run.budgetYuan = 0;
    expect(inspectBatch(run, base()).issues).toEqual([expect.stringContaining('超过本批限额')]);
    expect(
      restoreProject(serializeProject({ ...base(), workflow: run })).workflow?.budgetYuan,
    ).toBe(0);
    const unpriced = createWorkflow('image', false, defaults('openai'));
    unpriced.budgetYuan = 1;
    expect(inspectBatch(unpriced, base())).toMatchObject({
      known: 0,
      unknown: 1,
      issues: [expect.stringContaining('暂无报价')],
    });
  });
  it('only queues explicit terminal failure cards for batch retries', () => {
    const run = createWorkflow('a\nb\nc', false, config);
    const cards = run.steps.map((step, i) => {
      step.status = 'paused';
      step.outputCardId = 'c' + i;
      return {
        ...image,
        id: step.outputCardId,
        job: {
          id: 'job' + i,
          status: ['failed', 'running', 'rejected'][i],
          prompt: 'a',
          provider: 'ark' as const,
          config,
        },
      };
    });
    expect(failedBatchSteps(run, { ...base(), cards }).map(s => s.id)).toEqual([
      run.steps[0].id,
      run.steps[2].id,
    ]);
  });
  it('retains the original completion date and estimate after card deletion and backup restore', () => {
    const old = restoreProject(serializeProject(base()));
    expect(old.usage).toEqual([
      expect.objectContaining({
        id: 'frame',
        state: 'finished',
        yuan: 0.3,
        at: Date.parse(image.generatedAt!),
      }),
    ]);
    const removed = withUsage({ ...old, cards: [] }, old);
    expect(restoreProject(serializeProject(removed)).usage).toEqual(old.usage);
    const pending = withUsage(
      { ...old, cards: [{ ...image, id: 'unsubmitted', generatedAt: undefined }] },
      old,
    );
    expect(pending.usage).toEqual(old.usage);
  });
  it('merges offline replies without duplicating them or attaching them to an unrelated shot', () => {
    const note = { id: 'n1', text: 'cut here', author: 'A', at: 1 };
    const thread: ShotReview = {
      id: 'review',
      shotId: cut.id,
      messages: [note],
      resolved: false,
      statusAt: 1,
    };
    const reply = { ...note, id: 'reply', author: 'B', at: 2, text: 'done' };
    const update = { ...thread, resolved: true, statusAt: 3, messages: [note, reply] };
    const incoming = readReviews([update, { ...thread, id: 'other', shotId: 'outside' }, null]);
    const result = mergeReviews([thread], incoming, [cut]);
    expect(result).toEqual({ reviews: [update], skipped: 1 });
    expect(mergeReviews(result.reviews, [thread, update], [cut]).reviews).toEqual([update]);
    const reopened = { ...thread, resolved: false, statusAt: 4 };
    const project = restoreProject(
      serializeProject({ ...base(), reviews: mergeReviews([update], [reopened], [cut]).reviews }),
    );
    expect(project.reviews?.[0]).toMatchObject({
      statusAt: 4,
      resolved: false,
      messages: [note, reply],
    });
  });
  it('renders a read-only screening page with frame-accurate cut positions and excludes private project fields', () => {
    const shot = { card: image, duration: 1.25, from: 0, volume: 1, fadeIn: 0, fadeOut: 0 };
    const page = reviewPage('<day & night> __PLAYER__', [
      { ...shot, shotId: 'one"quote' },
      { ...shot, shotId: 'two' },
    ]);
    const dom = new DOMParser().parseFromString(page, 'text/html');
    expect(dom.querySelector('h1')?.textContent).toBe('<day & night> __PLAYER__');
    expect(dom.querySelectorAll('option')[0].value).toBe('one"quote');
    expect(Number(dom.querySelectorAll('option')[1].dataset.at)).toBe(38 / 30);
    expect(dom.querySelector('video')?.getAttribute('src')).toBe('film.mp4');
    for (const value of [image.prompt, image.name, image.src]) expect(page).not.toContain(value);
  });
});
