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
import { putMedia } from '../project/media-store';
import { markImageFailed, placeImageCard } from './failed-image';
import {
  acknowledgeTask,
  addImageTask,
  addVideoTask,
  cancelTask,
  isEnded,
  taskResult,
  watchTasks,
  type EngineTask,
} from './engine-tasks';

/** The placeholder a desktop image generation leaves on the canvas until its result arrives. */
export const ENGINE_IMAGE_LABEL = '图片生成中';
const WAITING_MEDIA = placeholder('图片生成中');
export const engineImage = (card?: Card) => card?.label === ENGINE_IMAGE_LABEL;

export interface EngineImageRequest {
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
export type EngineOutcome = { ok: true } | { ok: false; message: string };

type Options = {
  projectId: string;
  update: UpdateProject;
};

const findCard = (draft: ProjectState, id?: string) => draft.cards.find(item => item.id === id);

/** The finished file on its card. Images drop their job; videos keep it, as page generations do. */
async function placeResult(task: EngineTask, update: UpdateProject) {
  const blob = await taskResult(task.id);
  const mediaId = await putMedia(blob);
  const src = URL.createObjectURL(blob);
  update(draft => {
    const card = findCard(draft, task.context?.cardId);
    if (!card) return;
    Object.assign(card, {
      src,
      mediaId,
      mimeType: blob.type,
      generatedAt: new Date().toISOString(),
    });
    card.label = task.context?.label ?? (task.kind === 'video' ? 'AI 生成视频' : 'AI 生成图片');
    if (task.kind !== 'video') {
      card.kind = 'image';
      delete card.job;
    } else if (card.job) {
      card.kind = 'video';
      card.duration = card.job.config.duration;
      card.job = { ...card.job, status: 'succeeded', engine: false, error: '' };
    }
  }, false);
}

/** Why it ended, on its card. A video the engine lost track of can still be queried by its job id. */
function placeFailure(task: EngineTask, message: string, update: UpdateProject) {
  const cardId = task.context?.cardId;
  update(draft => {
    const card = findCard(draft, cardId);
    if (!card?.job) return;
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
  teamBilling: isAccountKey(config.key) ? config.teamBilling : undefined,
});

export function useEngineTasks({ projectId, update }: Options) {
  const enabled = isDesktop();
  const waiters = useRef(new Map<string, (outcome: EngineOutcome) => void>());
  const settling = useRef(new Set<string>());
  const latestUpdate = useRef(update);
  latestUpdate.current = update;

  useEffect(() => {
    if (!enabled) return;
    const settle = async (task: EngineTask) => {
      const update = latestUpdate.current;
      if (!task.context?.cardId || settling.current.has(task.id)) return;
      settling.current.add(task.id);
      let outcome: EngineOutcome = { ok: true };
      try {
        if (task.status === 'succeeded') await placeResult(task, update);
        else {
          const message =
            task.status === 'cancelled'
              ? '已取消，没有发出请求'
              : (task.error?.message ?? '生成失败');
          outcome = { ok: false, message: displayProviderError(message) };
          placeFailure(task, message, update);
        }
        await acknowledgeTask(task.id);
      } catch {
        // Left in the engine: the next snapshot (a reconnect or the next launch) tries again.
        settling.current.delete(task.id);
        outcome = {
          ok: false,
          message: msg(
            '结果已经生成，但没能放上画布；重新打开这个项目会再试',
            'The result is ready but could not be added to the canvas. Reopen the project to try again.',
          ),
        };
      }
      waiters.current.get(task.id)?.(outcome);
    };
    const seen = (task: EngineTask) => {
      if (task.context?.projectId !== projectId) return;
      if (isEnded(task.status)) void settle(task);
      else if (task.status === 'running' || task.needsKey)
        updatePendingTask(latestUpdate.current, task);
    };
    return restorePaidJobs(projectId, seen, watchTasks);
  }, [enabled, projectId]);

  /** Hands the task to the engine and waits until its result is on the canvas. */
  async function hand(
    taskId: string,
    cardId: string,
    add: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<EngineOutcome> {
    const done = new Promise<EngineOutcome>(resolve => waiters.current.set(taskId, resolve));
    try {
      await add();
    } catch (error) {
      // Never reached the engine: nothing was sent or charged, so the placeholder can go.
      waiters.current.delete(taskId);
      update(draft => {
        draft.cards = draft.cards.filter(item => item.id !== cardId);
      }, false);
      throw error;
    }
    // Stopping only stops this page from waiting; a queued task is also taken off the queue.
    // A running one finishes anyway, and its result still replaces the placeholder.
    const stop = () => {
      void cancelTask(taskId).catch(() => {});
      waiters.current.get(taskId)?.({
        ok: false,
        message: msg('已停止本页等待', 'Stopped waiting locally'),
      });
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await done;
    } finally {
      signal.removeEventListener('abort', stop);
      waiters.current.delete(taskId);
    }
  }

  async function run(request: EngineImageRequest, signal: AbortSignal): Promise<EngineOutcome> {
    const { config } = request;
    const cardId = uid();
    const taskId = uid();
    const card = imagePlaceholder(request, cardId, taskId);
    update(draft => placeImageCard(draft, card, request.replace));
    request.onCard?.(cardId);
    return hand(
      taskId,
      cardId,
      () =>
        addImageTask({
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
        }),
      signal,
    );
  }

  async function runVideo(
    request: EngineVideoRequest,
    signal: AbortSignal,
  ): Promise<EngineOutcome> {
    const { config } = request;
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
    );
  }

  return enabled ? { run, runVideo } : null;
}

function updatePendingTask(update: UpdateProject, task: EngineTask) {
  update(draft => {
    const job = findCard(draft, task.context?.cardId)?.job;
    if (!job) return;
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
    job.status = 'running';
    job.error = '';
    if (task.progress !== undefined) job.progress = task.progress;
  }, false);
}
