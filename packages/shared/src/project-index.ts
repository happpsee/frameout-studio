// Keep the raw v1 data, including extensions a newer client may have stored.
// No dependency on the current tab, storage, account or UI language.
type Fields = Record<string, unknown>;
export type ProjectIndexEntry = Fields & { id: string; team?: Fields; deletedAt?: number };
export type ProjectIndex = Fields & {
  version: 1;
  lastOpenedId?: string;
  projects: ProjectIndexEntry[];
};

/** Both the lobby and the server must consider a trash entry expired before deleting its files. */
export const DELETED_PROJECT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const PROJECT_INDEX_NUMBERS = [
  'createdAt',
  'updatedAt',
  'cardCount',
  'shotCount',
  'durationSeconds',
] as const;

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

export function validateProjectIndexEntry(value: unknown): asserts value is ProjectIndexEntry {
  if (!object(value) || typeof value.id !== 'string' || !/^[a-z0-9]{1,40}$/.test(value.id))
    invalid();
  for (const key of ['title', 'coverMediaId', 'coverSrc']) {
    if (key in value && typeof value[key] !== 'string') invalid();
  }
  for (const key of [...PROJECT_INDEX_NUMBERS, 'deletedAt']) {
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

/** Only a genuinely missing file is an empty library. Preserve sparse v1 rows and extensions. */
export function parseProjectIndex(raw: string | null): ProjectIndex {
  if (raw === null) return { version: 1, projects: [] };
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
  const ids = new Set<string>();
  for (const entry of projects) {
    validateProjectIndexEntry(entry);
    if (ids.has(entry.id)) invalid();
    ids.add(entry.id);
  }
  return { ...extra, version, lastOpenedId, projects };
}
