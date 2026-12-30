import { msg, getLocale } from '../../i18n';
import { displayProjectTitle } from '../../core/project/project';
import type { ProjectSummary } from '../../core/project/projects';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long a deleted project stays restorable. */
export const TRASH_DAYS = 30;

/** 00:12 or 1:02:03. */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}

/** "刚刚", "12 分钟前", "3 天前", or a date once it is a month old. */
export function timeAgo(time: number, now: number): string {
  const elapsed = Math.max(0, now - time);
  if (elapsed < MINUTE) return msg('刚刚', 'Just now');
  if (elapsed < HOUR)
    return msg(`${Math.floor(elapsed / MINUTE)} 分钟前`, `${Math.floor(elapsed / MINUTE)} min ago`);
  if (elapsed < DAY)
    return msg(`${Math.floor(elapsed / HOUR)} 小时前`, `${Math.floor(elapsed / HOUR)} hr ago`);
  const days = Math.floor(elapsed / DAY);
  if (days === 1) return msg('昨天', 'Yesterday');
  if (days < 30) return msg(`${days} 天前`, `${days} days ago`);
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  if (getLocale() === 'en')
    return date.toLocaleDateString('en', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' as const }),
    });
  const day = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return sameYear ? day : `${date.getFullYear()} 年 ${day}`;
}

export type ProjectStage = 'blank' | 'material' | 'film';

export function projectStage(project: ProjectSummary): ProjectStage {
  if (project.shotCount > 0) return 'film';
  return project.cardCount > 0 ? 'material' : 'blank';
}

/** The short status under a card title; the stage itself is the badge on the cover. */
export function projectStatus(project: ProjectSummary): string {
  const stage = projectStage(project);
  if (stage === 'film')
    return msg(
      `${project.shotCount} 个镜头 · ${formatDuration(project.durationSeconds)}`,
      `${project.shotCount} ${project.shotCount === 1 ? 'shot' : 'shots'} · ${formatDuration(project.durationSeconds)}`,
    );
  if (stage === 'material')
    return msg(
      `${project.cardCount} 个素材`,
      `${project.cardCount} ${project.cardCount === 1 ? 'asset' : 'assets'}`,
    );
  return msg('空白', 'Empty');
}

/** A failed purge can leave an expired project in the trash until cleanup is retried. */
export function daysLeft(deletedAt: number, now: number): number {
  if (now - deletedAt > TRASH_DAYS * DAY) return 0;
  const left = Math.ceil((deletedAt + TRASH_DAYS * DAY - now) / DAY);
  return Math.min(TRASH_DAYS, Math.max(1, left));
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

const searchText = (value: string) => value.normalize('NFKC').toLocaleLowerCase();

/** Every term can match either the project title or the team shown on its card. */
export function matchingProjects(projects: ProjectSummary[], query: string) {
  if (!query.trim()) return projects;
  const terms = searchText(query.trim()).split(/\s+/);
  return projects.filter(project => {
    const title = searchText(displayProjectTitle(project.title));
    const team = searchText(project.team?.name ?? '');
    return terms.every(term => title.includes(term) || team.includes(term));
  });
}
