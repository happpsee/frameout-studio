// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import UsageReport from './UsageReport';
import { collectUsage, mergeUsage, type UsageEntry } from '../../core/generation/usage-history';
import type { Card } from '../../types';
afterEach(() => {
  cleanup();
  localStorage.clear();
});
const observation = (yuan: number | null, at: number): UsageEntry => ({
  id: 'generation',
  at,
  provider: 'ark',
  model: 'model',
  kind: 'video',
  state: 'finished',
  yuan,
});
test('the all-projects report counts a priced restored copy once and filters by the completion date before the estimate arrived', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
  store('frameout-projects-v1', {
    version: 1,
    projects: [
      { id: 'older', title: '档案', updatedAt: 5 },
      { id: 'restored', title: '恢复副本', updatedAt: 3 },
    ],
  });
  const now = Date.now();
  const old = observation(null, now - 10 * 86400000);
  const priced = observation(7.55, now);
  for (const [id, entry] of [
    ['older', old],
    ['restored', priced],
  ] as const)
    store('frameout-project-' + id, {
      version: 1,
      title: id,
      cards: [],
      sequence: [],
      usage: [entry],
    });
  render(<UsageReport close={() => {}} />);
  expect(await screen.findByText('¥7.55', { selector: 'p > strong' })).toBeTruthy();
  expect(screen.getByText(/1 条结果/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('项目'), { target: { value: 'restored' } });
  expect(screen.getByText('¥7.55', { selector: 'p > strong' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('项目'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('时间'), { target: { value: 7 } });
  expect(screen.getByText(/0 条结果/)).toBeTruthy();
});
test('reconciles failures, legacy unknown dates and late estimates independent of copy order', () => {
  const unpriced = observation(null, 54321);
  const free = observation(0, 0);
  const failed: UsageEntry = { ...unpriced, state: 'failed', at: 123 };
  const expected = [{ ...free, at: 54321 }];
  expect(mergeUsage([failed, free, unpriced])).toEqual(expected);
  expect(mergeUsage([unpriced, free, failed])).toEqual(expected);
  const a = observation(5, 100000);
  const b = observation(7.55, 120000);
  expect(mergeUsage([unpriced, a, b])).toEqual([{ ...b, at: 54321 }]);
  expect(mergeUsage([b, a, unpriced])).toEqual([{ ...b, at: 54321 }]);
  const finished: Card = {
    id: 'generation',
    kind: 'image',
    x: 0,
    y: 0,
    src: 'file',
    provider: 'ark',
    name: 'out',
    size: '1K',
    generatedAt: new Date(200000).toISOString(),
  };
  const entries = collectUsage([{ ...unpriced, kind: 'image' }], [finished], 0)!;
  expect(entries[0]).toMatchObject({ at: 54321, yuan: 0.3 });
  expect(collectUsage([{ ...entries[0], at: 0, yuan: 0 }], [finished], 0)?.[0]).toMatchObject({
    at: 200000,
    yuan: 0,
  });
});
