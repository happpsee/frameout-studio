import { msg } from '../../i18n';
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import type { ProjectState, UpdateProject, Workflow } from '../../types';
import type { useGeneration } from './useGeneration';
import { createWorkflow, nextStep, recordEvent, type PlannedShot } from './workflow';
import { failedImage } from './failed-image';
import { PROVIDER_CAPABILITIES } from '@frameout/shared';
import { instantiateTemplate, type WorkflowTemplate } from './workflow-templates';
import { resolveStepInputs } from './workflow-inputs';
import { loadLibrary } from '../world/world-library';
import { BatchPicturesChanged } from './batch-cast';
import { approveConnections, connectionNotice } from './template-billing';
import type { TemplateDrop, TemplateOrigin } from './template-drop';
import { freeSpot } from '../canvas/canvas-layout';
import { bindBudgetReferences, failedBatchSteps, inspectBatch } from './batch-check';

type Options = {
  project: ProjectState;
  projectRef: MutableRefObject<ProjectState>;
  update: UpdateProject;
  generation: ReturnType<typeof useGeneration>;
  flush: () => Promise<void>;
  createCheckpoint: (name: string) => string;
  toast: (message: string) => void;
  openSettings?: (notice: string) => void;
  enabled: boolean;
};

export function useWorkflow(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const executing = useRef(false);
  const approved = useRef<ReturnType<typeof approveConnections> | null>(null);
  const pictures = useRef(new Map<string, string[]>());
  const starting = useRef(false);
  const mounted = useRef(true);

  const mutate = useCallback((id: string, recipe: (workflow: Workflow) => void) => {
    latest.current.update(draft => {
      if (draft.workflow?.id === id) recipe(draft.workflow);
    }, false);
  }, []);
  const isBusy = useCallback(() => {
    const { generation, projectRef } = latest.current;
    const running = projectRef.current.workflow?.status === 'running';
    return generation.active || executing.current || starting.current || running;
  }, []);
  const dropTemplate = useRef<TemplateDrop | null>(null);
  const prepareTemplate = useCallback(
    (
      template: WorkflowTemplate,
      bindings: Record<string, string>,
      prompts: Record<string, string>,
      origin?: TemplateOrigin,
    ) => {
      const { projectRef, update } = latest.current;
      const project = projectRef.current;
      if (isBusy()) throw new Error('请先暂停并等待当前步骤完成');
      const workflow = instantiateTemplate(template, bindings, prompts, project);
      workflow.origin = origin ?? {
        x: (120 - project.camera.x) / project.camera.zoom,
        y: (100 - project.camera.y) / project.camera.zoom,
      };
      recordEvent(workflow, '已绑定模板输入，等待确认生成');
      update(draft => {
        draft.workflow = workflow;
      }, false);
    },
    [isBusy],
  );
  /**
   * Stops the plan from starting another shot. A shot already submitted is paid for, so it keeps
   * running and its result still lands on the canvas.
   */
  const pause = useCallback(() => {
    const workflow = latest.current.projectRef.current.workflow;
    if (!workflow || workflow.status !== 'running') return;
    mutate(workflow.id, value => {
      value.status = 'paused';
      recordEvent(value, '已暂停：正在生成的镜头会完成并保留，之后不再开始新镜头');
    });
  }, [mutate]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!options.enabled) pause();
  }, [options.enabled, pause]);

  /** `from` ties the plan to the script note it was written in and places results beside it. */
  type PlanSource = { noteId: string; origin: { x: number; y: number } };
  const plan = useCallback(
    (text: string, withVideo: boolean, from?: PlanSource, shots?: PlannedShot[]) => {
      const { generation, projectRef, update } = latest.current;
      if (isBusy()) throw new Error(msg('请先停止当前生成', 'Stop the current generation first.'));
      if (withVideo && !PROVIDER_CAPABILITIES[generation.config.provider].video)
        throw new Error(
          msg(
            '图生视频计划需要选择支持视频的供应商',
            'Image-to-video plans require a provider that supports video.',
          ),
        );
      const workflow = createWorkflow(text, withVideo, generation.config, shots);
      const camera = projectRef.current.camera;
      workflow.origin = from?.origin ?? {
        x: (120 - camera.x) / camera.zoom,
        y: (100 - camera.y) / camera.zoom,
      };
      if (from) workflow.noteId = from.noteId;
      recordEvent(workflow, `已编排 ${workflow.steps.length} 个步骤，等待开始`);
      update(draft => {
        draft.workflow = workflow;
      }, false);
    },
    [isBusy],
  );
  const start = useCallback(async () => {
    const { generation, projectRef, createCheckpoint, flush, toast, openSettings } = latest.current;
    const workflow = projectRef.current.workflow;
    if (!workflow || isBusy()) return;
    const next = nextStep(workflow);
    if (!next) {
      toast(
        msg(
          '请先处理需要重新生成的步骤，或重新编排计划',
          'Review steps that need regeneration or create a new plan.',
        ),
      );
      return;
    }
    const connection = approveConnections(workflow, generation.config);
    if (!connection(next, generation.config)) {
      (openSettings ?? toast)(connectionNotice(workflow, next, generation.config));
      return;
    }
    const batch = bindBudgetReferences(workflow, projectRef.current);
    const { issues, budgetPictures, needsLibrary } = inspectBatch(batch, projectRef.current);
    if (needsLibrary) void loadLibrary().catch(() => {});
    if (issues.length) return toast(issues[0]);
    starting.current = true;
    try {
      const checkpointId =
        workflow.checkpointId || createCheckpoint(msg('工作流开始前', 'Before shot plan'));
      mutate(workflow.id, value => {
        value.checkpointId = checkpointId;
        if (batch !== workflow) value.steps = batch.steps;
      });
      await flush();
      if (!mounted.current || !latest.current.enabled) return;
      approved.current = connection;
      pictures.current = budgetPictures;
      mutate(workflow.id, value => {
        value.status = 'running';
        recordEvent(value, '开始执行镜头计划');
      });
    } catch {
      toast(
        msg(
          '计划保存失败，请检查存储后重试',
          'Could not save the plan. Check your storage and try again.',
        ),
      );
    } finally {
      starting.current = false;
    }
  }, [mutate, isBusy]);

  const retry = useCallback(
    (stepId: string) => {
      const { projectRef, update } = latest.current;
      const workflow = projectRef.current.workflow;
      if (!workflow || isBusy()) return;
      // A storyboard frame can already be in the cut. Keep its slot until the retry lands.
      const target = workflow.steps.find(item => item.id === stepId);
      const failed = projectRef.current.cards.find(card => card.id === target?.outputCardId);
      if (failedImage(failed) && !target?.replace)
        update(draft => {
          draft.cards = draft.cards.filter(card => card.id !== failed.id);
          if (draft.selected === failed.id) draft.selected = null;
        }, false);
      mutate(workflow.id, value => {
        const step = value.steps.find(item => item.id === stepId);
        if (!step || step.status === 'succeeded') return;
        // A known provider job must be queried, never silently submitted again.
        const card = latest.current.projectRef.current.cards.find(
          item => item.id === step.outputCardId,
        );
        if (card?.job?.id && !['failed', 'cancelled', 'rejected'].includes(card.job.status))
          step.status = 'paused';
        else {
          step.status = 'queued';
          if (step.replace && failedImage(failed)) step.replace = failed.id;
          delete step.outputCardId;
        }
        delete step.error;
        value.status = 'paused';
        recordEvent(value, '已由用户确认重试此步骤', step.id);
      });
    },
    [mutate, isBusy],
  );

  useEffect(() => {
    const workflow = options.project.workflow;
    if (workflow?.status !== 'running') approved.current = null;
    if (
      !options.enabled ||
      !workflow ||
      workflow.status !== 'running' ||
      executing.current ||
      options.generation.active
    )
      return;
    const step = nextStep(workflow);
    if (!step) {
      mutate(workflow.id, value => {
        value.status = value.steps.every(item => item.status === 'succeeded')
          ? 'completed'
          : 'paused';
        recordEvent(
          value,
          value.status === 'completed' ? '镜头计划已完成' : '计划等待处理失败或中断的步骤',
        );
      });
      return;
    }
    const config = step.config ?? workflow.config;
    if (!approved.current?.(step, latest.current.generation.config)) {
      const message =
        '请核对付款方式、供应商和 API 地址后继续：' + config.provider + ' · ' + config.baseUrl;
      mutate(workflow.id, value => {
        value.status = 'paused';
        recordEvent(value, message, step.id);
      });
      latest.current.toast(message);
      return;
    }
    executing.current = true;
    const workflowId = workflow.id;
    const existing = options.project.cards.find(card => card.id === step.outputCardId);
    const imageIndex = workflow.steps
      .filter(item => item.mode === 'image')
      .findIndex(item => item.id === step.id);
    const columnWidth = workflow.steps.some(item => item.mode === 'video') ? 640 : 320;
    mutate(workflowId, value => {
      const current = value.steps.find(item => item.id === step.id)!;
      current.status = 'running';
      delete current.error;
      recordEvent(
        value,
        `开始${step.mode === 'image' ? '生成图片' : existing ? '查询原视频任务' : '生成视频'}`,
        step.id,
      );
    });
    void (async () => {
      let error = '';
      let needsReview = false;
      try {
        // Persist the claimed step before starting a request that can be billed.
        await latest.current.flush();
        if (
          !mounted.current ||
          latest.current.projectRef.current.workflow?.id !== workflowId ||
          latest.current.projectRef.current.workflow?.status !== 'running'
        )
          return;
        const activeConfig = approved.current?.(step, latest.current.generation.config);
        if (!activeConfig) {
          needsReview = true;
          throw new Error(
            '连接已变更，请切回 ' + config.provider + ' · ' + config.baseUrl + ' 后继续',
          );
        }
        if (step.outputCardId && !existing)
          throw new Error(
            msg(
              '之前的结果素材已不可用，请核对供应商后确认是否重新生成',
              'The previous result is unavailable. Check with the provider before regenerating.',
            ),
          );
        if (
          existing?.job?.engine &&
          !['succeeded', 'failed', 'cancelled'].includes(existing.job.status)
        )
          throw new Error('本机队列正在处理原任务，结果就绪后可继续计划');
        if (existing && step.mode === 'image') {
          if (failedImage(existing))
            throw new Error(existing.job.error || msg('图片生成失败', 'Image generation failed'));
          if (existing.missingMedia)
            throw new Error(
              msg(
                '结果素材无法读取，请先恢复素材',
                'Could not read the result. Restore the asset first.',
              ),
            );
        } else if (existing?.job?.status === 'succeeded') {
          // Completion can be persisted before the scheduler records its result.
        } else if (existing && step.mode === 'video') {
          if (!existing.job?.id)
            throw new Error(
              msg(
                '未取得任务号，请先到供应商核对，再决定是否重新生成',
                'No task ID received. Check with your provider before regenerating.',
              ),
            );
          await latest.current.generation.resume(
            existing,
            workflow.templateName ? activeConfig : undefined,
          );
        } else {
          const project = latest.current.projectRef.current;
          if (workflow.budgetYuan !== undefined && !pictures.current.has(step.id))
            throw new BatchPicturesChanged();
          const { firstFrame, ...inputs } = resolveStepInputs(step, workflow, project);
          const index = workflow.templateName ? workflow.steps.indexOf(step) : imageIndex;
          const position = {
            x: (workflow.origin?.x || 0) + (index % 2) * columnWidth,
            y: (workflow.origin?.y || 0) + Math.floor(index / 2) * 280,
          };
          await latest.current.generation.generate(firstFrame, {
            prompt: step.prompt,
            mode: step.mode,
            config: activeConfig,
            template: Boolean(workflow.templateName),
            budgetPictures: step.mode === 'image' ? pictures.current.get(step.id) : undefined,
            ...inputs,
            textIds: step.textIds,
            replace: step.replace,
            lineAtGeneration: step.lineAtGeneration,
            position: workflow.templateName ? freeSpot(project.cards, position) : position,
            onCard: id =>
              latest.current.update(draft => {
                if (draft.workflow?.id !== workflowId) return;
                const current = draft.workflow.steps.find(item => item.id === step.id);
                if (current) current.outputCardId = id;
                const card = draft.cards.find(item => item.id === id);
                if (card && draft.workflow.noteId) card.noteId = draft.workflow.noteId;
              }, false),
          });
        }
      } catch (caught) {
        if (caught instanceof BatchPicturesChanged) {
          needsReview = true;
          if (mounted.current) latest.current.toast(caught.message);
        }
        error = caught instanceof Error ? caught.message : msg('步骤执行失败', 'Step failed');
      } finally {
        executing.current = false;
        if (mounted.current) {
          mutate(workflowId, value => {
            const current = value.steps.find(item => item.id === step.id);
            if (!current) return;
            const card = latest.current.projectRef.current.cards.find(
              item => item.id === current.outputCardId,
            );
            const success =
              !error &&
              card &&
              !card.missingMedia &&
              (!card.job || card.job.status === 'succeeded');
            if (success) {
              current.status = 'succeeded';
              delete current.error;
              recordEvent(value, '步骤完成，结果已加入画布', step.id);
            } else {
              // A failed image is on the canvas with its reason; the step waits for a retry.
              current.status =
                needsReview && !current.outputCardId
                  ? 'queued'
                  : failedImage(card)
                    ? 'failed'
                    : 'paused';
              current.error = error || card?.job?.error || '步骤已中断，请核对供应商后重试';
              value.status = 'paused';
              recordEvent(value, current.error, step.id);
            }
          });
        }
      }
    })();
  }, [options.project, options.enabled, options.generation.active, mutate]);

  return {
    setBudget(yuan: number | undefined) {
      const run = latest.current.projectRef.current.workflow;
      if (
        !run ||
        run.status === 'running' ||
        starting.current ||
        (yuan !== undefined && (!Number.isFinite(yuan) || yuan < 0))
      )
        return;
      mutate(run.id, draft => {
        draft.budgetYuan = yuan;
      });
    },
    prepareFailedRetries() {
      const project = latest.current.projectRef.current;
      const run = project.workflow;
      if (run && !starting.current)
        for (const step of failedBatchSteps(run, project)) retry(step.id);
    },
    plan,
    prepareTemplate,
    dropTemplate,
    config: options.generation.config,
    start,
    pause,
    retry,
    running: options.project.workflow?.status === 'running',
    settling: executing.current,
  };
}
