import { batchPictures } from './batch-cast';
import { sourced } from '../../shell/settings/account';
import { isProviderId } from '@frameout/shared';
import type { ProjectState, Workflow, WorkflowStep } from '../../types';
import { referenceCards, supportsReferences } from './consistency';
import { formatYuan, configuredQuote } from './pricing';
import { templateQuote } from './template-billing';
import {
  acceptsMedia,
  checkInputRoles,
  readyMedia,
  stepDependencies,
  stepInputs,
} from './workflow-inputs';

function problem(step: WorkflowStep, run: Workflow, project: ProjectState): string | undefined {
  const previous = run.steps.slice(0, run.steps.indexOf(step));
  try {
    checkInputRoles({ ...step, inputs: stepInputs(step) }, (step.config ?? run.config).provider);
  } catch (error) {
    return error instanceof Error ? error.message : '生成设置不可用';
  }
  if (!step.prompt.trim()) return '请补充提示词';
  for (const id of stepDependencies(step)) {
    const parent = previous.find(item => item.id === id);
    if (!parent) return '找不到上游步骤';
    if (
      parent.status === 'succeeded' &&
      !project.cards.some(card => card.id === parent.outputCardId && readyMedia(card))
    )
      return '上游步骤的结果素材不可用';
  }
  for (const input of stepInputs(step)) {
    const parent =
      input.source === 'step' ? previous.find(item => item.id === input.id) : undefined;
    if (parent && parent.status !== 'succeeded') {
      if (!acceptsMedia(input, parent.mode)) return '上游步骤的输出类型与此输入不匹配';
      continue;
    }
    const card = project.cards.find(item => item.id === (parent?.outputCardId ?? input.id));
    if (!card || !readyMedia(card)) return '绑定的输入素材缺失，请恢复素材或重新绑定';
    if (!acceptsMedia(input, card.kind)) return '输入素材类型或声音片段不匹配';
  }
}

/** A capped batch must submit the reference count it quoted, even if the project changes between calls. */
export function bindBudgetReferences(run: Workflow, project: ProjectState): Workflow {
  if (run.budgetYuan === undefined) return run;
  const references = referenceCards(project);
  return {
    ...run,
    steps: run.steps.map(step => {
      if (
        step.mode !== 'image' ||
        step.status !== 'queued' ||
        step.outputCardId ||
        step.inputs ||
        step.dependsOn
      )
        return step;
      const provider = (step.config ?? run.config).provider;
      return {
        ...step,
        inputs:
          isProviderId(provider) && supportsReferences(provider)
            ? references.map(card => ({ source: 'card', role: 'reference', id: card.id }))
            : [],
      };
    }),
  };
}

/** Only new submissions cost money. Checking an existing task is always free here. */
export function inspectBatch(run: Workflow, project: ProjectState) {
  const issues: string[] = [];
  const waiting: string[] = [];
  const budgetPictures = new Map<string, string[]>();
  const unavailable = new Set<string>();
  let needsLibrary = false;
  let known = 0;
  let unknown = 0;
  let pending = 0;
  for (const [index, step] of run.steps.entries()) {
    if (
      ['failed', 'cancelled'].includes(step.status) ||
      (step.status === 'paused' && !step.outputCardId)
    )
      unavailable.add(step.id);
    if (step.status !== 'queued' || step.outputCardId) continue;
    if (stepDependencies(step).some(id => unavailable.has(id))) {
      waiting.push(`第 ${index + 1} 步等待上游恢复`);
      unavailable.add(step.id);
      continue;
    }
    pending++;
    const issue = problem(step, run, project);
    if (issue) {
      issues.push(`第 ${index + 1} 步 · ${issue}`);
      unavailable.add(step.id);
    }
    const config = step.config ?? run.config;
    const references =
      step.inputs?.filter(input => input.role === 'reference').length ??
      referenceCards(project).length;
    const effective = run.templateName ? config : sourced({ ...config, key: '' }, step.mode);
    const pictures = batchPictures(step, project.world, effective, references);
    if (run.budgetYuan !== undefined) {
      if (pictures) budgetPictures.set(step.id, pictures);
      else needsLibrary = true;
    }
    const price = !pictures
      ? null
      : run.templateName
        ? templateQuote(step, pictures.length)
        : configuredQuote(effective, step.mode, references + pictures.length, false);
    if (price === null) unknown++;
    else known += price;
  }
  known = Math.round(known * 100) / 100;
  if (run.budgetYuan !== undefined && pending > 0) {
    if (needsLibrary) issues.push('还无法确认世界观参考图，请在素材库加载完成后重试。');
    else if (unknown) issues.push('部分步骤暂无报价。请改用有报价的模型，或清除本批限额。');
    if (known > run.budgetYuan)
      issues.push(
        `待提交步骤预估 ${formatYuan(known)}，超过本批限额 ${formatYuan(run.budgetYuan)}`,
      );
  }
  return { issues, waiting, known, unknown, pending, budgetPictures, needsLibrary };
}

/** Batch retry is restricted to terminal items. Ambiguous submissions keep their manual reconciliation path. */
export function failedBatchSteps(run: Workflow, project: ProjectState) {
  return run.steps.filter(step => {
    if (!['failed', 'paused', 'cancelled'].includes(step.status)) return false;
    const job = project.cards.find(card => card.id === step.outputCardId)?.job;
    return job && ['failed', 'rejected', 'cancelled'].includes(job.status);
  });
}
