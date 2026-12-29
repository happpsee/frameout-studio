import { msg } from '../../i18n';
import { PROJECTS_INDEX_KEY, readStoredValue } from './desktop-storage';
import { InvalidProjectIndexError, parseProjectIndex } from './merge-index';

export type IndexProblem = 'unavailable' | 'damaged' | 'newer';
let checked: string | null = null;
let problem: IndexProblem | null = null;

/** Check the stored value without running migration or creating an empty project list. */
export function projectIndexProblem(): IndexProblem | null {
  let raw: string | null;
  try {
    raw = readStoredValue(PROJECTS_INDEX_KEY);
  } catch {
    return 'unavailable';
  }
  if (raw === checked) return problem;
  checked = raw;
  try {
    parseProjectIndex(raw);
    problem = null;
  } catch (error) {
    problem = error instanceof InvalidProjectIndexError && error.newer ? 'newer' : 'damaged';
  }
  return problem;
}

export const unavailableStorageMessage = () =>
  msg(
    '无法访问浏览器存储。请允许此网站使用本地存储后重试。',
    'Browser storage is unavailable. Allow this site to use local storage, then try again.',
  );
