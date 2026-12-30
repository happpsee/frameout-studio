import { expect, it } from 'vitest';
import { accountPriceFen, voiceFen } from './index.ts';

it('rounds only a real fraction of a fen up, including fractions close to an integer', () => {
  expect(accountPriceFen(1.5, 1.12)).toBe(168);
  expect(accountPriceFen(4, 1.1)).toBe(440);
  expect(accountPriceFen(0.56, 1)).toBe(56);
  expect(accountPriceFen(0.62, 1.2)).toBe(75);
  expect(accountPriceFen(0.01, 1 + Number.EPSILON)).toBe(2);
  expect(accountPriceFen(1.5, 1.1200000000000003)).toBe(169);
  expect(accountPriceFen(2e-8, 1e6)).toBe(2);
  expect(accountPriceFen(1e-25, 1e23)).toBe(1);
});

it('never returns an unsafe, non-positive or non-finite paid quote', () => {
  expect(accountPriceFen(0.01, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  for (const price of [0, -1, NaN, Infinity, Number.MAX_VALUE])
    expect(accountPriceFen(price, 1)).toBeNull();
  for (const rate of [-1, 0, 0.99, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_VALUE])
    expect(accountPriceFen(0.01, rate)).toBeNull();
});

it('rounds voice 3.0 by billed characters without adding a fen on exact boundaries', () => {
  const voice = 'speaker_v3_uranus_bigtts';
  const text = '字'.repeat(312) + 'a';
  // 625 billed characters at 150 fen per 10,000, marked up by 2.24.
  expect(voiceFen(text, voice, 2.24)).toBe(21);
  expect(voiceFen(text + 'a', voice, 2.24)).toBe(22);
  expect(voiceFen('', voice, 1)).toBe(0);
  expect(voiceFen('a'.repeat(100), 'speaker_uranus_bigtts', 1.5)).toBe(5);
});
