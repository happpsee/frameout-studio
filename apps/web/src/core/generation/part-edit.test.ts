import { expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { partRequest } from './part-edit';

it('makes the new picture beside the old, from it and its marked copy', () => {
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:marked' });
  const card: Card = { id: 'p', x: 0, y: 0, name: '镜头 3', src: 'blob:p', kind: 'image' };
  const painted = partRequest(card, '换成一把黑伞', new Blob(['x'], { type: 'image/png' }));
  expect(painted).toMatchObject({ mode: 'image', near: card });
  expect(painted.references.map(item => item.id)).toEqual(['p', 'p-marked']);
  // The new card is named from the prompt's start: what the user asked for.
  expect(painted.prompt.startsWith('换成一把黑伞')).toBe(true);
  expect(painted.prompt).toContain('红色');
  const whole = partRequest(card, '改成逆光', null);
  expect(whole.references).toEqual([card]);
  expect(whole.prompt).not.toContain('红色');
  vi.unstubAllGlobals();
});
