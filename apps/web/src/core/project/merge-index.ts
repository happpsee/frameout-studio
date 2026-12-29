// Keep the raw v1 data, including extensions a newer client may have stored.
// No dependency on the current tab, storage, account or UI language.
type Fields = Record<string, unknown>;
type Row = Fields & { id: string; team?: Fields };
interface Index {
  rows: Map<string, Row>;
  lastOpenedId?: string;
  extra: Fields;
}

const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const numeric = ['createdAt', 'updatedAt', 'cardCount', 'shotCount', 'durationSeconds'];
const optional = [
  'deletedAt',
  'teamWalletUser',
  'coverSrc',
  'coverMediaId',
  'coverKind',
  'team',
  'storage',
];

export class InvalidProjectIndexError extends Error {
  readonly newer: boolean;

  constructor(newer: boolean) {
    super('项目列表格式无效或含有重复的项目 ID，已停止合并。');
    this.name = 'InvalidProjectIndexError';
    this.newer = newer;
  }
}
function invalid(newer = false): never {
  throw new InvalidProjectIndexError(newer);
}
function conflict(): never {
  const error = new Error('项目列表存在冲突，请重新加载项目列表后再试。');
  error.name = 'ProjectIndexConflictError';
  throw error;
}

function validate(value: unknown): asserts value is Row {
  if (!object(value) || typeof value.id !== 'string' || !/^[a-z0-9]{1,40}$/.test(value.id))
    invalid();
  for (const key of ['title', 'coverMediaId', 'coverSrc']) {
    if (key in value && typeof value[key] !== 'string') invalid();
  }
  for (const key of [...numeric, 'deletedAt']) {
    const n = value[key];
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 0)) invalid();
  }
  for (const key of ['shotCount', 'cardCount'])
    if (key in value && !Number.isSafeInteger(value[key])) invalid();
  if ('coverKind' in value && value.coverKind !== 'image' && value.coverKind !== 'video') invalid();
  if ('storage' in value && value.storage !== 'legacy') invalid();
  const { team, teamWalletUser } = value;
  if (
    team !== undefined &&
    (!object(team) ||
      typeof team.id !== 'string' ||
      !/^[-\w]{1,64}$/.test(team.id) ||
      ('name' in team && typeof team.name !== 'string'))
  )
    invalid();
  if (
    teamWalletUser !== undefined &&
    (!team ||
      typeof teamWalletUser !== 'number' ||
      !Number.isSafeInteger(teamWalletUser) ||
      teamWalletUser <= 0)
  )
    invalid();
}

function parse(raw: string | null): Index {
  const rows = new Map<string, Row>();
  if (raw === null) return { rows, extra: {} };
  let value: unknown;
  try {
    value = JSON.parse(raw, (_key, v) => {
      // Avoid rewriting an overflowing number as null or silently rounding a large identifier.
      if (
        typeof v === 'number' &&
        (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
      )
        invalid();
      return v;
    });
  } catch {
    invalid();
  }
  if (!object(value)) invalid();
  const { version, projects, lastOpenedId, ...extra } = value;
  if (version !== 1 || !Array.isArray(projects))
    invalid(typeof version === 'number' && version > 1);
  if (lastOpenedId !== undefined && typeof lastOpenedId !== 'string') invalid();
  for (const entry of projects) {
    validate(entry);
    if (rows.has(entry.id)) invalid();
    rows.set(entry.id, entry);
  }
  return { rows, lastOpenedId, extra };
}

/** Shared v1 validation for opening a library, copying browser projects and reconciling writes. */
export function parseProjectIndex(raw: string | null) {
  const { rows, lastOpenedId, extra } = parse(raw);
  return { ...extra, version: 1 as const, lastOpenedId, projects: [...rows.values()] };
}

// JSON object member order is immaterial. Array order inside extension fields is meaningful.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
}

function choose(base: unknown, local: unknown, remote: unknown) {
  if (same(base, local) || same(local, remote)) return remote;
  if (same(base, remote)) return local;
  conflict();
}

function mergeFields(base: Fields, local: Fields, remote: Fields) {
  // A Map also handles extension keys such as "__proto__" as plain data.
  const fields = new Map(Object.entries(remote));
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
    const value = choose(
      Object.hasOwn(base, key) ? base[key] : undefined,
      Object.hasOwn(local, key) ? local[key] : undefined,
      fields.get(key),
    );
    if (value === undefined) fields.delete(key);
    else fields.set(key, value);
  }
  return Object.fromEntries(fields);
}

// A browser opening a sparse old row supplies these defaults before editing it.
// Treat them as the starting value if either side has normalized the field.
function baseline(base: Row, local?: Row, remote?: Row): Row {
  const view = { ...base };
  for (const key of numeric)
    if (!(key in base) && (local?.[key] === 0 || remote?.[key] === 0)) view[key] = 0;
  if (!base.title && (local?.title === '未命名项目' || remote?.title === '未命名项目'))
    view.title = '未命名项目';
  return view;
}

// projects.ts skips extensions it doesn't know about. Only recognized optional fields can
// be intentionally cleared by leaving them out of the local row.
function localView(base: Row, local: Row): Row {
  const view = { ...base, ...local };
  for (const key of optional) if (!(key in local)) delete view[key];
  if (base.team && local.team && base.team.id === local.team.id) {
    view.team = { ...base.team, ...local.team };
    const name = base.team.name;
    if (typeof name === 'string' && local.team.name === name.slice(0, 40)) view.team.name = name;
    if (!('name' in base.team) && local.team.name === '') delete view.team.name;
  }
  return view;
}

const wallet = (row: Row) => [row.team?.id, row.teamWalletUser];
const cover = (row: Row) => [row.coverKind, row.coverMediaId, row.coverSrc];
function mergeRow(base: Row, local: Row, remote: Row): Row {
  // A change to the trash state affects the survival of every other field.
  if (local.deletedAt !== remote.deletedAt && !same(base, remote) && !same(base, local)) conflict();
  // Never pair a payer with a different team, or a cover address with another cover's kind.
  choose(wallet(base), wallet(local), wallet(remote));
  choose(cover(base), cover(local), cover(remote));
  if (
    base.team &&
    local.team &&
    remote.team &&
    base.team.id === local.team.id &&
    base.team.id === remote.team.id
  ) {
    // Team names and extension fields can change independently within the same team.
    remote = { ...remote, team: mergeFields(base.team, local.team, remote.team) };
    local = { ...local, team: base.team };
  }
  const result = mergeFields(base, local, remote);
  validate(result);
  return result;
}

/** Replay only changes made against this tab's base onto the latest server index. */
export function mergeIndex(base: string | null, local: string, remote: string | null): string {
  if (typeof local !== 'string') invalid();
  const original = parse(base);
  const edited = parse(local);
  const latest = parse(remote);
  if (remote === null && original.rows.size) conflict();

  // Keep server order and append only independent local creations. A physically removed
  // project can stay absent or conflict with an edit, but cannot be accidentally recreated.
  const rows = new Map(latest.rows);
  for (const [id, entry] of original.rows) {
    const here = edited.rows.get(id);
    const there = latest.rows.get(id);
    const before = baseline(entry, here, there);
    const current = there && baseline(there, before);
    if (!here) {
      if (current && !same(current, before)) conflict();
      rows.delete(id);
      continue;
    }
    const proposed = localView(before, here);
    if (same(proposed, before)) continue;
    if (!current) conflict();
    rows.set(id, mergeRow(before, proposed, current));
  }
  for (const [id, created] of edited.rows) {
    if (original.rows.has(id)) continue;
    const existing = latest.rows.get(id);
    if (existing && !same(created, existing)) conflict();
    if (!existing) rows.set(id, created);
  }

  const localOpen = edited.lastOpenedId !== original.lastOpenedId;
  const remoteOpen = latest.lastOpenedId !== original.lastOpenedId;
  const candidates = localOpen
    ? [edited.lastOpenedId, remoteOpen ? latest.lastOpenedId : undefined]
    : [latest.lastOpenedId];
  const lastOpenedId = candidates.find(
    id => id !== undefined && rows.has(id) && rows.get(id)?.deletedAt === undefined,
  );
  const extra = mergeFields(original.extra, { ...original.extra, ...edited.extra }, latest.extra);
  return JSON.stringify({ ...extra, version: 1, lastOpenedId, projects: [...rows.values()] });
}
