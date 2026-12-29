import { expect, it } from 'vitest';
import { mergeIndex } from './merge-index';

const row = (id: string, extra = {}) => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 2,
  cardCount: 0,
  shotCount: 0,
  durationSeconds: 0,
  ...extra,
});
const index = (projects: unknown[], extra = {}) =>
  JSON.stringify({ version: 1, projects, ...extra });
const merged = (base: string | null, local: string, remote: string | null) =>
  JSON.parse(mergeIndex(base, local, remote));
const a = row('a');
const b = row('b');
const c = row('c');
const team = { id: 'studio-42', name: '示例团队' };

it('keeps independent creations, remote order and each summary despite different local sorting', () => {
  const base = index([a, b]);
  const local = index([b, { ...a, title: '本地新标题' }, c, row('d')]);
  const remote = index([row('e'), { ...b, cardCount: 11 }, a]);
  const result = merged(base, local, remote);
  expect(result.projects).toEqual([
    row('e'),
    { ...b, cardCount: 11 },
    { ...a, title: '本地新标题' },
    c,
    row('d'),
  ]);
  expect(merged(base, local, JSON.stringify(result))).toEqual(result);
});

it.each([null, index([])])(
  'merges simultaneous first writes from a missing or empty base',
  base => {
    expect(merged(base, index([a]), null).projects).toEqual([a]);
    expect(merged(base, index([]), index([b])).projects).toEqual([b]);
    expect(merged(base, index([a]), index([b])).projects).toEqual([b, a]);
  },
);

it('keeps remote summaries, a local rename and an independent choice of team wallet', () => {
  const member = { ...a, team };
  const selected = { ...member, teamWalletUser: 7, title: '新名称' };
  const latest = {
    ...member,
    team: { ...team, name: '改名后' },
    cardCount: 5,
    updatedAt: 3,
    coverSrc: 'https://fixture.invalid/x',
    coverKind: 'image',
  };
  expect(merged(index([member]), index([selected]), index([latest])).projects).toEqual([
    { ...latest, title: '新名称', teamWalletUser: 7 },
  ]);
  expect(
    merged(index([selected]), index([member]), index([{ ...selected, shotCount: 2 }])).projects,
  ).toEqual([{ ...member, shotCount: 2 }]);
});

it('combines trash with unrelated changes but rejects edits of the trashed row in either direction', () => {
  const oldA = { ...a, coverMediaId: 'media-a', coverKind: 'video' };
  const base = index([oldA, b], { lastOpenedId: 'a' });
  const moved = index([{ ...oldA, deletedAt: 6 }, b]);
  const changed = index([{ ...a, cardCount: 2 }, b]);
  const independent = index([oldA, { ...b, shotCount: 3 }]);
  expect(merged(base, moved, independent).projects).toEqual([
    { ...oldA, deletedAt: 6 },
    { ...b, shotCount: 3 },
  ]);
  expect(merged(base, changed, independent).projects).toEqual([
    { ...a, cardCount: 2 },
    { ...b, shotCount: 3 },
  ]);
  expect(() => mergeIndex(base, moved, changed)).toThrow(/冲突/);
  expect(() => mergeIndex(base, changed, moved)).toThrow(/冲突/);
});

it('does not revive purged projects from a stale tab and rejects a concurrent edit to a removed row', () => {
  const expired = { ...a, deletedAt: 123 };
  const base = index([expired, b]);
  const unchanged = index([b, expired, c]);
  const purged = index([b]);
  expect(merged(base, unchanged, purged).projects).toEqual([b, c]);
  expect(merged(base, purged, unchanged).projects).toEqual([b, c]);
  expect(merged(base, purged, purged).projects).toEqual([b]);
  const restored = index([a, b]);
  expect(() => mergeIndex(base, restored, purged)).toThrow(/冲突/);
  expect(() => mergeIndex(base, purged, restored)).toThrow(/冲突/);
});

it('recognizes defaults inserted by older clients without erasing extensions or reviving cleaned rows', () => {
  const old = {
    id: 'a',
    title: 'a',
    createdAt: 1,
    updatedAt: 2,
    team: { ...team, role: 'owner' },
    future: { l: [1, 2] },
  };
  const base = index([old], { settings: { show: true } });
  const local = index([{ ...a, team }, b]);
  const remote = index([{ ...old, cardCount: 7, team: { ...team, role: 'editor' } }], {
    settings: { show: false },
  });
  expect(merged(base, local, remote)).toEqual({
    version: 1,
    projects: [...JSON.parse(remote).projects, b],
    settings: { show: false },
  });
  expect(merged(base, local, index([])).projects).toEqual([b]);
});

it('does not confuse object key order with an edit and treats unusual extension keys as data', () => {
  const extensions = JSON.parse(
    '{"__proto__":{"safe":false},"constructor":"value","future":{"a":1,"b":[false,null]}}',
  );
  const prior = { ...a, ...extensions };
  const reordered = { ...prior, future: { b: [false, null], a: 1 } };
  const remote = { ...prior, future: { a: 2, b: [false, null] } };
  const result = merged(
    index([prior]),
    index([{ ...reordered, title: '改名' }]),
    index([remote], extensions),
  );
  expect(result.projects).toEqual([{ ...remote, title: '改名' }]);
  expect(result.__proto__).toEqual({ safe: false });
  expect(Object.hasOwn({}, 'safe')).toBe(false);
});

it('keeps only a valid last-opened project, preferring the local navigation when both changed', () => {
  const base = index([a, b, c], { lastOpenedId: 'a' });
  const local = index([a, b, c], { lastOpenedId: 'b' });
  const remote = index([a, b, c], { lastOpenedId: 'c' });
  expect(merged(base, local, remote).lastOpenedId).toBe('b');
  expect(merged(base, base, remote).lastOpenedId).toBe('c');
  expect(
    merged(base, local, index([a, { ...b, deletedAt: 3 }, c], { lastOpenedId: 'c' })).lastOpenedId,
  ).toBe('c');
  expect(merged(base, local, index([a, c]))).not.toHaveProperty('lastOpenedId');
  expect(merged(null, index([], { lastOpenedId: 'absent' }), null)).not.toHaveProperty(
    'lastOpenedId',
  );
});

it('accepts identical concurrent edits but refuses divergent fields and ID collisions', () => {
  const prior = { ...a, team };
  const base = index([prior]);
  const local = index([{ ...prior, title: '本地' }]);
  expect(merged(base, local, local)).toEqual(JSON.parse(local));
  for (const field of [
    'title',
    'teamWalletUser',
    'cardCount',
    'updatedAt',
    'deletedAt',
    'future',
  ]) {
    const text = field === 'title';
    expect(() =>
      mergeIndex(
        base,
        index([{ ...prior, [field]: text ? 'a1' : 7 }]),
        index([{ ...prior, [field]: text ? 'a2' : 9 }]),
      ),
    ).toThrow(/冲突/);
  }
  expect(() => mergeIndex(null, base, local)).toThrow(/冲突/);
  expect(() => mergeIndex(base, base, null)).toThrow(/冲突/);
});

it('does not silently apply a wallet choice to a different team or combine competing covers', () => {
  const prior = { ...a, team };
  const moved = { ...a, team: { id: 'different', name: '另一组' } };
  expect(() =>
    mergeIndex(index([prior]), index([{ ...prior, teamWalletUser: 1 }]), index([moved])),
  ).toThrow(/冲突/);
  expect(() =>
    mergeIndex(
      index([a]),
      index([{ ...a, coverSrc: '/assets/one', coverKind: 'image' }]),
      index([{ ...a, coverMediaId: 'media-two', coverKind: 'image' }]),
    ),
  ).toThrow(/冲突/);
});

it.each([
  '',
  '{',
  'null',
  '[]',
  '{"projects":[]}',
  '{"version":2,"projects":[]}',
  '{"version":1,"projects":{}}',
  index([null]),
  index([{}]),
  index([{ id: '../invalid' }]),
  index([a, a]),
  index([{ ...a, id: 'a'.repeat(41) }]),
  index([{ ...a, deletedAt: 'invalid' }]),
  index([{ ...a, title: 3 }]),
  index([{ ...a, cardCount: -1 }]),
  index([{ ...a, team, teamWalletUser: 0 }]),
  index([], { lastOpenedId: 42 }),
])('rejects a corrupt index on any side %#', bad => {
  const valid = index([a]);
  for (const args of [
    [bad, valid, valid],
    [valid, bad, valid],
    [valid, valid, bad],
  ] as const) {
    expect(() => mergeIndex(...args)).toThrow(/项目列表/);
  }
});

it('accepts defaulted zeros from either browser without treating them as competing edits', () => {
  const base = index([{ id: 'a', title: 'a', createdAt: 1, updatedAt: 2 }]);
  const counted = index([{ ...a, cardCount: 4, shotCount: 1 }]);
  const renamed = index([{ ...a, title: '改名' }]);
  expect(merged(base, counted, renamed).projects).toEqual([
    { ...a, cardCount: 4, shotCount: 1, title: '改名' },
  ]);
  expect(merged(base, renamed, counted).projects).toEqual([
    { ...a, cardCount: 4, shotCount: 1, title: '改名' },
  ]);
});

it('keeps unknown team metadata when its name changes independently', () => {
  const prior = { ...a, team: { ...team, color: 'gray' } };
  const local = { ...a, team: { ...team, name: '新名字' } };
  const remote = { ...a, team: { ...team, color: 'blue', details: { a: 1 } } };
  expect(merged(index([prior]), index([local]), index([remote])).projects).toEqual([
    { ...a, team: { ...remote.team, name: '新名字' } },
  ]);
});

it('distinguishes deliberate navigation removal from a stale server pointer', () => {
  const base = index([a], { lastOpenedId: 'a' });
  expect(merged(base, index([a]), base)).not.toHaveProperty('lastOpenedId');
});

it('refuses invalid local writes and malformed numbers rather than replacing valid data', () => {
  expect(() => mergeIndex(index([a]), null as unknown as string, index([a]))).toThrow(/项目列表/);
  expect(() => mergeIndex(null, index([]), '{"version":1,"projects":[],"future":1e400}')).toThrow(
    /项目列表/,
  );
  expect(() =>
    mergeIndex(null, index([]), '{"version":1,"projects":[],"future":9007199254740993}'),
  ).toThrow(/项目列表/);
});
