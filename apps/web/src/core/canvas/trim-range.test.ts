import { expect, test } from 'vitest';
import { moveTrim, normalizeTrim } from './trim-range';

test('the picked range stays inside the video, the right way round, never shorter than 0.1 s', () => {
  expect(normalizeTrim({ start: 5, end: -1 }, 6)).toEqual({ start: 0, end: 5 });
  expect(normalizeTrim({ start: 6, end: 6 }, 6)).toEqual({ start: 5.9, end: 6 });
  // Moving keeps the length and stops at the ends.
  expect(moveTrim({ start: 1, end: 3 }, 10, 6)).toEqual({ start: 4, end: 6 });
});
