import type { Card, ProjectState, UpdateProject } from '../../types';
import { msg } from '../../i18n';
import { discardImportedMedia, putMedia } from '../project/media-store';
import { gridTargets, type PendingGrid } from '../storyboard/pending-grid';
import { fillGrid } from '../storyboard/shot-grid';
import { taskResult, type EngineTask } from './engine-tasks';

export interface EngineWorkspace {
  getProject: () => ProjectState;
  update: UpdateProject;
  flush: () => Promise<void>;
  toast?: (message: string) => void;
}

function place(card: Card, task: EngineTask, media: Partial<Card>) {
  Object.assign(card, media);
  card.label = task.context?.label ?? (task.kind === 'video' ? 'AI 生成视频' : 'AI 生成图片');
  if (task.kind !== 'video') {
    card.kind = 'image';
    delete card.job;
  } else if (card.job) {
    card.kind = 'video';
    card.duration = card.job.config.duration;
    card.job = { ...card.job, status: 'succeeded', engine: false, error: '' };
  }
}

/** One atomic project change publishes the master and all its tiles. A failed cut or a changed
 * input leaves the original available for a manual split, without touching any selected card. */
async function placeGrid(
  grid: PendingGrid,
  master: Card,
  blob: Blob,
  workspace: EngineWorkspace,
  commit: UpdateProject,
) {
  const shots = gridTargets(grid, workspace.getProject());
  if (shots) {
    try {
      await fillGrid(
        master,
        shots,
        grid.side,
        recipe =>
          commit(draft => {
            if (!gridTargets(grid, draft)) throw new Error('Storyboard changed while splitting');
            recipe(draft);
          }),
        blob,
      );
      return msg(
        '分镜已放回原位，宫格原图保留在画布上。',
        'Frames filled. The full grid is also on the canvas.',
      );
    } catch {
      // fillGrid discards all uncommitted tiles before we fall back to just the original.
    }
  }
  commit(() => {});
  return msg(
    '宫格原图已保留，未改动分镜。可用素材工具手动切图，无需再次生成。',
    'Grid saved. Frames were left untouched. Split it in Project assets without generating again.',
  );
}

export async function placeEngineResult(
  task: EngineTask,
  workspace: EngineWorkspace,
  live: () => boolean,
) {
  const { getProject, update, flush } = workspace;
  const id = task.context?.cardId;
  const pending = getProject().cards.find(card => card.id === id);
  // Acknowledgement can fail even after the project was saved. Never import a result twice.
  if (!pending?.job || pending.job.id !== task.id || pending.job.status === 'succeeded') {
    if (pending?.mediaId) await flush();
    return;
  }
  const grid = task.kind === 'image' ? pending.job.grid : undefined;
  const blob = await taskResult(task.id);
  if (!live()) return;
  const mediaId = await putMedia(blob);
  if (!live()) {
    await discardImportedMedia(mediaId);
    return;
  }
  const src = URL.createObjectURL(blob);
  const media = { src, mediaId, mimeType: blob.type, generatedAt: new Date().toISOString() };
  const commit: UpdateProject = recipe => {
    if (!live()) throw new Error('Project closed');
    update(draft => {
      const card = draft.cards.find(item => item.id === id);
      if (!card?.job || card.job.id !== task.id) throw new Error('Task no longer owns this card');
      place(card, task, media);
      recipe(draft);
    }, false);
  };
  let message;
  try {
    if (grid)
      message = await placeGrid(
        grid,
        { ...pending, ...media, job: undefined },
        blob,
        workspace,
        commit,
      );
    else commit(() => {});
  } catch (error) {
    URL.revokeObjectURL(src);
    await discardImportedMedia(mediaId).catch(() => {});
    throw error;
  }
  // Keep the engine's original until both the placement and the cleared plan are durable.
  if (grid) await flush();
  return message;
}
