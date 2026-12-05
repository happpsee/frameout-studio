import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { initialState, preferenceOnly, restoreProject, serializeProject } from '../project/project';
import { Inspector } from './TimelinePanels';
import { shotTakes, switchShotTake } from './shot-takes';

afterEach(cleanup);

const frame = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  name: id,
  kind: 'image',
  x: 0,
  y: 0,
  src: '/assets/' + id,
  ...extra,
});
const older = frame('older');
const newer = frame('newer', { takeGroupId: older.id });
const project = (): ProjectState => ({
  ...initialState(),
  cards: [older, newer],
  sequence: [
    { id: 'opening', cardId: newer.id, duration: 4, fadeIn: 0.25 },
    { id: 'reprise', cardId: newer.id, duration: 1.75, volume: 0.4 },
  ],
  notes: [{ id: 'note', kind: 'text', x: 12, y: 15, title: '导演备注', text: '保留远景' }],
  subtitles: [
    { id: 'sub', text: '天亮了', at: 0, length: 1, follow: { shotId: 'opening', time: 1 } },
  ],
});

test('the inspector previews without editing, then applies to only the selected occurrence', () => {
  const state = project();
  const preview = vi.fn();
  const draw = () => (
    <Inspector
      project={state}
      pick={{ kind: 'shot', id: 'opening' }}
      onPreview={preview}
      setPick={vi.fn()}
      commit={recipe => recipe(state)}
    />
  );
  const ui = render(draw());
  fireEvent.change(screen.getByRole('combobox', { name: '镜头版本' }), {
    target: { value: older.id },
  });
  fireEvent.click(screen.getByRole('button', { name: '预览此版' }));
  expect(preview).toHaveBeenCalledWith(older);
  expect(state).toEqual(project());
  fireEvent.click(screen.getByRole('button', { name: '用于此镜头' }));
  const expected = project();
  expected.sequence[0].cardId = older.id;
  expect(state).toEqual(expected);
  ui.rerender(draw());
  expect(screen.getByRole('option', { name: /older（当前）/ })).toBeTruthy();
  expect(restoreProject(serializeProject(state)).cards[1].takeGroupId).toBe(older.id);
  expect(restoreProject(serializeProject(state)).sequence).toEqual(expected.sequence);
});

test('older generated clips with one recorded first frame are takes; derived, unrelated and unfinished media stay out', () => {
  const job = {
    id: 'task',
    provider: 'ark' as const,
    prompt: '夜景',
    config: preferenceOnly({}),
    status: 'succeeded',
  };
  const clip = frame('clip', { kind: 'video', sourceId: 'first-frame', job, duration: 6 });
  const sibling = { ...clip, id: 'sibling', duration: 2 };
  const derived = frame('trim', { kind: 'video', sourceId: 'first-frame' });
  const state = project();
  state.cards = [
    clip,
    sibling,
    derived,
    { ...clip, id: 'other', sourceId: '' },
    { ...sibling, id: 'pending', job: { ...job, status: 'running' } },
    { ...sibling, id: 'missing', missingMedia: true },
  ];
  state.sequence[0] = { id: 'opening', cardId: clip.id, duration: 2, from: 3, volume: 0.7 };
  expect(shotTakes(state.cards, clip)).toEqual([clip, sibling]);
  expect(() => switchShotTake(state, 'opening', derived.id)).toThrow('不可用');
  expect(() => switchShotTake(state, 'opening', sibling.id)).toThrow('裁剪起点');
  expect(state.sequence[0].cardId).toBe(clip.id);
  state.sequence[0].from = 0.5;
  switchShotTake(state, 'opening', sibling.id);
  expect(state.sequence[0]).toEqual({
    id: 'opening',
    cardId: sibling.id,
    duration: 2,
    from: 0.5,
    volume: 0.7,
  });
});

test('independent legacy images remain independent, and later takes survive removal of their root card', () => {
  const unrelated = frame('unrelated', { prompt: older.prompt });
  expect(shotTakes([older, unrelated], older)).toEqual([older]);
  const last = frame('last', { takeGroupId: older.id });
  expect(shotTakes([newer, unrelated, last], newer)).toEqual([newer, last]);
});
