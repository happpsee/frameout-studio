import { recoverGridSubmission, releaseMissingGrids } from './grid-queue';
import { restorePaidJobs } from './restore-paid-jobs';
import { frameLine } from '../storyboard/input-versions';
import type { CastEntry } from '../world/cast';
import { displayProviderError } from './provider-error-text';
import { msg } from '../../i18n';
import { shotVideoName } from '../storyboard/shot-cards';
import { useEffect, useRef } from 'react';
import { PROVIDERS, isAccountKey } from '@frameout/shared';
import type { AIConfig, Card, ProjectState, UpdateProject } from '../../types';
import { isDesktop } from '../../platform';
import { PENDING_MEDIA, placeholder, preferenceOnly, uid } from '../project/project';
import { placeEngineResult, type EngineWorkspace } from './place-engine-result';
import { gridTargets, type PendingGrid } from '../storyboard/pending-grid';
import { discardPlaceholder, markImageFailed, placeImageCard } from './failed-image';
import { replaceVideoDraft } from '../canvas/card-links';
import {
  acknowledgeTask,
  addImageTask,
  addVideoTask,
  cancelTask,
  isEnded,
  watchTasks,
  type EngineTask,
} from './engine-tasks';

/** The placeholder a desktop image generation leaves on the canvas until its result arrives. */
export const ENGINE_IMAGE_LABEL = '图片生成中';
const WAITING_MEDIA = placeholder('图片生成中');
export const engineImage = (card?: Card) => card?.label === ENGINE_IMAGE_LABEL;

export interface EngineImageRequest {
  grid?: PendingGrid;
  /** What the user wrote; becomes the card's name and prompt. */
  text: string;
  /** What is sent: with the shared notes and reference roles. */
  prompt: string;
  references: string[];
  config: AIConfig;
  at: { x: number; y: number };
  label: string;
  /** Cards sent as references, so the canvas can show where the image came from. */
  referenceIds?: string[];
  textIds?: string[];
  takeGroupId?: string;
  /** The cast of the project's world it is made with. */
  cast?: CastEntry[];
  lineAtGeneration?: Card['lineAtGeneration'];
  replace?: string;
  onCard?: (id: string) => void;
}

export interface EngineVideoRequest {
  replace?: string;
  name?: string;
  text: string;
  /** With the shared notes. */
  prompt: string;
  /** The first frame, as a data URL. */
  reference?: string;
  /** With a first frame (Ark only): the picture the clip must end on, as a data URL. */
  lastFrame?: string;
  lastFrameId?: string;
  soundReferences?: Card['soundReferences'];
  textIds?: string[];
  /** Instead of a first frame (Ark only): reference images and audio, as data URLs. */
  images?: string[];
  audios?: string[];
  /** Cards the references came from, so the canvas draws lines from them. */
  referenceIds?: string[];
  source?: Card;
  takeGroupId?: string;
  /** The cast of the project's world it is made with. */
  cast?: CastEntry[];
  lineAtGeneration?: Card['lineAtGeneration'];
  config: AIConfig;
  at: { x: number; y: number };
  onCard?: (id: string) => void;
}

/** How a generation ended, for the page that is still waiting on it. */
export type EngineOutcome = { ok: true; message?: string } | { ok: false; message: string };

type Options = EngineWorkspace & { projectId: string };

const findCard = (draft: ProjectState, id?: string) => draft.cards.find(item => item.id === id);

/** Why it ended, on its card. A video the engine lost track of can still be queried by its job id. */
function placeFailure(task: EngineTask, message: string, update: UpdateProject) {
  const cardId = task.context?.cardId;
  update(draft => {
    const card = findCard(draft, cardId);
    if (!card?.job || card.job.id !== task.id) return;
    if (task.kind !== 'video') markImageFailed(card, message, { ...card.job.config, key: '' });
    else if (task.status === 'interrupted' && task.providerJobId)
      card.job = {
        ...card.job,
        id: task.providerJobId,
        status: 'paused',
        engine: false,
        error: message,
      };
    else card.job = { ...card.job, status: 'failed', engine: false, error: message };
    for (const step of draft.workflow?.steps ?? [])
      if (step.outputCardId === cardId) {
        step.status = card.job?.status === 'paused' ? 'paused' : 'failed';
        step.error = message;
      }
  }, false);
}

function imagePlaceholder(request: EngineImageRequest, cardId: string, taskId: string): Card {
  const { config } = request;
  return {
    id: cardId,
    ...request.at,
    name: request.text.slice(0, 18),
    prompt: request.text,
    src: WAITING_MEDIA,
    kind: 'image',
    provider: config.provider,
    size: config.imageSize,
    model: config.imageModel,
    generationConfig: preferenceOnly(config),
    label: ENGINE_IMAGE_LABEL,
    lineAtGeneration: request.lineAtGeneration,
    ...(request.takeGroupId && { takeGroupId: request.takeGroupId }),
    ...(request.cast?.length && { cast: request.cast }),
    ...(request.referenceIds?.length ? { referenceIds: request.referenceIds } : {}),
    ...(request.textIds?.length ? { textIds: request.textIds } : {}),
    job: {
      id: taskId,
      provider: config.provider,
      status: 'queued',
      prompt: request.text,
      config: preferenceOnly(config),
      ...(request.grid && { engine: true, grid: request.grid }),
    },
  };
}

function videoPlaceholder(request: EngineVideoRequest, cardId: string, taskId: string): Card {
  const { config } = request;
  return {
    id: cardId,
    ...request.at,
    name: request.name ?? shotVideoName(request.source, request.text),
    prompt: request.text,
    sourceId: request.source?.id ?? '',
    lineAtGeneration: request.lineAtGeneration ?? frameLine(request.source),
    lastFrameId: request.lastFrameId,
    soundReferences: request.soundReferences,
    textIds: request.textIds,
    ...(request.takeGroupId && { takeGroupId: request.takeGroupId }),
    ...(request.cast?.length && { cast: request.cast }),
    ...(request.referenceIds?.length ? { referenceIds: request.referenceIds } : {}),
    src: request.source?.src || PENDING_MEDIA,
    kind: 'image',
    provider: config.provider,
    label: '视频任务',
    job: {
      id: taskId,
      provider: config.provider,
      status: 'queued',
      prompt: request.text,
      config: preferenceOnly(config),
      engine: true,
    },
  };
}

/**
 * Desktop only: generations go to the local task engine, so they finish even when the window
 * closes. A placeholder card waits on the canvas; when the task ends, the result (or the reason it
 * failed) takes its place, now or the next time this project opens.
 */
const paymentOf = (config: AIConfig) => ({
  apiKey: config.key,
  quotedMarkup: isAccountKey(config.key) ? config.quotedMarkup : undefined,
  teamBilling: isAccountKey(config.key) ? config.teamBilling : undefined,
});

async function submitImage(
  options: Options,
  request: EngineImageRequest,
  cardId: string,
  taskId: string,
  signal: AbortSignal,
  recover: () => Promise<string | undefined>,
) {
  const { config } = request;
  const { projectId } = options;
  if (request.grid) {
    // Persist the local layout and shot revisions before handing off a paid request.
    await options.flush();
    if (
      signal.aborted ||
      findCard(options.getProject(), cardId)?.job?.id !== taskId ||
      !gridTargets(request.grid, options.getProject())
    )
      throw new Error('Grid submission cancelled');
  }
  try {
    await addImageTask({
      id: taskId,
      provider: config.provider,
      baseUrl: config.baseUrl,
      model: config.imageModel,
      request: {
        prompt: request.prompt,
        references: request.references,
        size: config.imageSize,
      },
      context: { projectId, cardId, label: request.label },
      ...paymentOf(config),
    });
  } catch (error) {
    if (!request.grid) throw error;
    return recover();
  }
}

function useTaskEvents(options: Options) {
  const { projectId } = options;
  const enabled = isDesktop();
  const waiters = useRef(
    new Map<string, { resolve: (outcome: EngineOutcome) => void; observed?: boolean }>(),
  );
  const receive = useRef<((task: EngineTask) => void) | null>(null);
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const settling = new Set<string>();
    const settle = async (task: EngineTask) => {
      const workspace = latest.current;
      if (!task.context?.cardId || settling.has(task.id)) return;
      settling.add(task.id);
      let outcome: EngineOutcome = { ok: true };
      try {
        if (task.status === 'succeeded') {
          const message = await placeEngineResult(task, workspace, () => live);
          if (message) outcome = { ok: true, message };
        } else {
          const message =
            task.status === 'cancelled'
              ? '已取消，没有发出请求'
              : (task.error?.message ?? '生成失败');
          outcome = { ok: false, message: displayProviderError(message) };
          const grid = findCard(workspace.getProject(), task.context.cardId)?.job?.grid;
          placeFailure(task, message, workspace.update);
          if (grid) await workspace.flush();
        }
        if (live) await acknowledgeTask(task.id);
      } catch {
        // Left in the engine: the next snapshot (a reconnect or the next launch) tries again.
        settling.delete(task.id);
        outcome = {
          ok: false,
          message: msg(
            '结果已经生成，但没能放上画布；重新打开这个项目会再试',
            'The result is ready but could not be added to the canvas. Reopen the project to try again.',
          ),
        };
      }
      const waiter = waiters.current.get(task.id);
      if (waiter) waiter.resolve(outcome);
      else if (live && outcome.ok && outcome.message) workspace.toast?.(outcome.message);
    };
    const seen = (task: EngineTask) => {
      if (task.context?.projectId !== projectId) return;
      const waiter = waiters.current.get(task.id);
      if (waiter) waiter.observed = true;
      if (isEnded(task.status)) void settle(task);
      else if (
        task.status === 'running' ||
        task.needsKey ||
        findCard(latest.current.getProject(), task.context.cardId)?.job?.grid
      )
        updatePendingTask(latest.current.update, task);
    };
    receive.current = seen;
    const stop = restorePaidJobs(projectId, seen, listener =>
      watchTasks(event => {
        if (!live) return;
        if (event.type === 'snapshot')
          releaseMissingGrids(
            latest.current,
            event.tasks,
            id => waiters.current.has(id) || settling.has(id),
          );
        listener(event);
      }),
    );
    return () => {
      live = false;
      receive.current = null;
      stop();
    };
  }, [enabled, projectId]);

  return { enabled, waiters, receive };
}

export function useEngineTasks(options: Options) {
  const { projectId, update } = options;
  const { enabled, waiters, receive } = useTaskEvents(options);
  /** Hands the task to the engine and waits until its result is on the canvas. */
  async function hand(
    taskId: string,
    cardId: string,
    add: () => Promise<void | string>,
    signal: AbortSignal,
    { replaced, accepted }: { replaced?: Card; accepted?: () => void },
  ): Promise<EngineOutcome> {
    const done = new Promise<EngineOutcome>(resolve => waiters.current.set(taskId, { resolve }));
    try {
      const unconfirmed = await add();
      if (unconfirmed) {
        waiters.current.delete(taskId);
        return { ok: false, message: unconfirmed };
      }
    } catch (error) {
      // Never reached the engine: nothing was sent or charged, so the placeholder can go.
      waiters.current.delete(taskId);
      update(draft => discardPlaceholder(draft, cardId, taskId, replaced), false);
      throw error;
    }
    // Stopping only stops this page from waiting; a queued task is also taken off the queue.
    // A running one finishes anyway, and its result still replaces the placeholder.
    const stop = () => {
      void cancelTask(taskId).catch(() => {});
      waiters.current.get(taskId)?.resolve({
        ok: false,
        message: msg('已停止本页等待', 'Stopped waiting locally'),
      });
    };
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    try {
      accepted?.();
      return await done;
    } finally {
      signal.removeEventListener('abort', stop);
      waiters.current.delete(taskId);
    }
  }

  async function run(request: EngineImageRequest, signal: AbortSignal): Promise<EngineOutcome> {
    const cardId = uid();
    const taskId = uid();
    const card = imagePlaceholder(request, cardId, taskId);
    const replaced = request.replace ? findCard(options.getProject(), request.replace) : undefined;
    update(draft => placeImageCard(draft, card, request.replace));
    request.onCard?.(cardId);
    return hand(
      taskId,
      cardId,
      () =>
        submitImage(options, request, cardId, taskId, signal, () =>
          recoverGridSubmission(
            options,
            cardId,
            taskId,
            () => !!waiters.current.get(taskId)?.observed,
            () => receive.current,
          ),
        ),
      signal,
      { replaced },
    );
  }

  async function runVideo(
    request: EngineVideoRequest,
    signal: AbortSignal,
  ): Promise<EngineOutcome> {
    const { config, replace } = request;
    const preset = PROVIDERS[config.provider];
    const cardId = uid();
    const taskId = uid();
    const card = videoPlaceholder(request, cardId, taskId);
    update(draft => {
      draft.cards.push(card);
      draft.selected = cardId;
    });
    request.onCard?.(cardId);
    return hand(
      taskId,
      cardId,
      () =>
        addVideoTask({
          id: taskId,
          provider: config.provider,
          baseUrl: config.baseUrl,
          model: config.videoModel || preset.defaultVideoModel,
          request: {
            prompt: request.prompt,
            ...(request.reference ? { reference: request.reference } : {}),
            ...(request.lastFrame ? { lastFrame: request.lastFrame } : {}),
            ...(request.images?.length ? { images: request.images } : {}),
            ...(request.audios?.length ? { audios: request.audios } : {}),
            ratio: config.videoRatio,
            duration: Number(config.duration || preset.videoDurations[0] || 5),
            resolution: config.resolution,
          },
          context: { projectId, cardId, label: 'AI 生成视频' },
          ...paymentOf(config),
        }),
      signal,
      {
        accepted: replace
          ? () => update(draft => replaceVideoDraft(draft, replace, cardId), false)
          : undefined,
      },
    );
  }

  return enabled ? { run, runVideo } : null;
}

function updatePendingTask(update: UpdateProject, task: EngineTask) {
  update(draft => {
    const job = findCard(draft, task.context?.cardId)?.job;
    if (!job || job.id !== task.id) return;
    if (job.grid) job.status = task.status;
    if (task.needsKey) {
      job.error =
        task.teamBilling || task.paymentSource === 'account'
          ? msg(
              '等待原账号的付款凭据，请核对登录状态',
              'Waiting for the original account. Check your sign-in.',
            )
          : msg('等待提交时的供应商密钥', 'Waiting for the original provider key.');
      return;
    }
    if (!job.grid) job.status = 'running';
    job.error = '';
    if (task.progress !== undefined) job.progress = task.progress;
  }, false);
}
