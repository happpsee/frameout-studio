import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';
import type { Card } from '../../types';
import { readStoredValue } from '../project/desktop-storage';
import { getMedia } from '../project/media-store';
import { restoreProject } from '../project/project';
import { prepareProject, projectDataKeys } from '../project/projects';
import type { TeamDetail } from './teams';

export type Episode = {
  id: string;
  title: string;
  editor_id: number | null;
  series_id: string | null;
};
export type Decision = 'approved' | 'redo';
export type Opinion = {
  at_ms: number;
  message: string;
  mention_id: number | null;
  decision: Decision | null;
};
export type Take = {
  id: string;
  version: number;
  author_id: number;
  duration_ms: number;
  notes: (Opinion & { author_id: number })[];
};
export type Slot = {
  number: number;
  revision: number;
  assignee_id: number | null;
  status: 'assigned' | 'submitted' | Decision;
  takes: Take[];
};
export type Cut = Episode & {
  me: number;
  can_direct: boolean;
  can_comment: boolean;
  viewers: number[];
  deliverers: number[];
  shots: Slot[];
};
export type Run = (request: Promise<Cut>, focus?: number) => Promise<boolean>;
export const teamPath = (team: TeamDetail) => '/teams/' + team.id + '/episodes';
export const nameOf = (team: TeamDetail, id: number | null) =>
  id === null
    ? msg('待分配', 'Unassigned')
    : (team.members.find(m => m.userId === id)?.email ?? msg('已离队', 'Former member'));
export const statusName = (status: Slot['status']) =>
  ({
    assigned: msg('待交付', 'Assigned'),
    submitted: msg('待审片', 'In review'),
    redo: msg('重做', 'Redo'),
    approved: msg('通过', 'Approved'),
  })[status];
export function time(ms: number) {
  ms = Math.round(ms / 10) * 10;
  return (
    Math.floor(ms / 60000)
      .toString()
      .padStart(2, '0') +
    ':' +
    ((ms % 60000) / 1000).toFixed(2).padStart(5, '0')
  );
}
export function post(path: string, body: unknown, method = 'POST') {
  return accountCall<Cut>(path, { method, body: JSON.stringify(body) });
}

/** Read the member's chosen project locally. Never attach card metadata to a delivery. */
export async function privateVideos(projectId: string) {
  await prepareProject(projectId);
  const raw = readStoredValue(projectDataKeys(projectId).project);
  if (!raw) return [];
  return restoreProject(JSON.parse(raw)).cards.filter(
    card =>
      card.kind === 'video' &&
      (!card.job || card.job.status === 'succeeded') &&
      (card.mediaId || card.src.startsWith('data:video/')),
  );
}
export async function privateFile(card: Card) {
  const clip = card.mediaId
    ? await getMedia(card.mediaId)
    : card.src.startsWith('data:video/')
      ? await (await fetch(card.src)).blob()
      : null;
  if (!clip || !clip.size || !clip.type.startsWith('video/'))
    throw new Error(msg('请先把视频导入画布', 'Import the video onto your canvas first.'));
  if (clip.size > 100 * 1024 * 1024)
    throw new Error(msg('请交付 100 MB 内的视频', 'Choose a video up to 100 MB.'));
  return clip;
}
export function deliver(path: string, shot: Slot, clip: Blob, durationMs: number) {
  const form = new FormData();
  form.set('number', String(shot.number));
  form.set('revision', String(shot.revision));
  form.set('duration_ms', String(durationMs));
  form.set('video', clip, clip.type === 'video/webm' ? 'shot.webm' : 'shot.mp4');
  return accountCall<Cut>(path + '/deliver', { method: 'POST', body: form });
}
