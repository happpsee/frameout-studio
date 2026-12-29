import { expect, it } from 'vitest';
import { InvalidProjectIndexError, parseProjectIndex } from './project-index.ts';

it('keeps sparse v1 entries, their order, tombstones and unknown fields', () => {
  const old = {
    version: 1,
    lastOpenedId: 'film',
    projects: [
      { id: 'film', storage: 'legacy', extension: ['x', 0] },
      { id: 'a', team: { id: 'old-team', extra: 4 }, teamWalletUser: 1, deletedAt: 0 },
    ],
    settings: { sort: 'name' },
  };
  expect(parseProjectIndex(JSON.stringify(old))).toEqual(old);
  expect(parseProjectIndex(null)).toEqual({ version: 1, projects: [] });
});

it('distinguishes unsupported future formats from damaged or empty data', () => {
  for (const raw of ['', 'null', '{"version":1}', '{"version":2,"projects":[]}']) {
    expect(() => parseProjectIndex(raw)).toThrow(
      expect.objectContaining({
        name: 'InvalidProjectIndexError',
        newer: raw.includes('"version":2'),
      }),
    );
  }
});

it.each([
  { teamWalletUser: 1 },
  { team: { id: 'x/y' } },
  { team: { id: 't', name: 7 } },
  { shotCount: 0.5 },
  { deletedAt: -1 },
  { coverKind: 'poster' },
  { coverMediaId: 123 },
  { storage: 'other' },
])('rejects invalid v1 metadata %#', bad => {
  const raw = JSON.stringify({ version: 1, projects: [{ id: 'film', ...bad }] });
  expect(() => parseProjectIndex(raw)).toThrow(InvalidProjectIndexError);
});
