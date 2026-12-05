import type {
  AIConfig,
  Card,
  ProjectState,
  Workflow,
  WorkflowInput,
  WorkflowStep,
} from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { isProviderId, PROVIDER_CAPABILITIES } from '@frameout/shared';

export function readInput(value: WorkflowInput): WorkflowInput | undefined {
  if (
    !value ||
    !['card', 'step'].includes(value.source) ||
    typeof value.id !== 'string' ||
    !value.id ||
    !['reference', 'firstFrame', 'lastFrame', 'sound'].includes(value.role)
  )
    return;
  const { source, id, role } = value;
  if (role !== 'sound') return { source, id, role };
  if (!Number.isFinite(value.from) || !Number.isFinite(value.length)) return;
  return { source, id, role, from: value.from, length: value.length };
}

export const readyMedia = (card: Card) =>
  Boolean(
    card.src &&
    !card.missingMedia &&
    card.label !== DRAFT_LABEL &&
    (!card.job || card.job.status === 'succeeded'),
  );

export function stepDependencies(step: Pick<WorkflowStep, 'dependsOn' | 'inputs'>) {
  return [
    ...(step.dependsOn ? [step.dependsOn] : []),
    ...(step.inputs ?? []).filter(input => input.source === 'step').map(input => input.id),
  ];
}

export function checkInputRoles(
  step: Pick<WorkflowStep, 'mode' | 'inputs'>,
  provider: Workflow['config']['provider'],
) {
  const roles = (step.inputs ?? []).map(input => input.role);
  if (!isProviderId(provider)) throw new Error('步骤的生成供应商不可用');
  if (step.mode === 'image') {
    if (
      roles.some(role => role !== 'reference') ||
      (roles.length && !PROVIDER_CAPABILITIES[provider].references)
    )
      throw new Error('图片步骤的输入与供应商不兼容');
    return;
  }
  const first = roles.filter(role => role === 'firstFrame').length;
  const last = roles.filter(role => role === 'lastFrame').length;
  const references = roles.includes('reference') || roles.includes('sound');
  if (
    !PROVIDER_CAPABILITIES[provider].video ||
    first > 1 ||
    last > 1 ||
    (last && !first) ||
    (first && references) ||
    (provider !== 'ark' && (last || references))
  )
    throw new Error('视频步骤的首尾帧、参考素材或供应商组合不可用');
}

export function stepInputs(step: WorkflowStep): WorkflowInput[] {
  return (
    step.inputs ??
    (step.dependsOn ? [{ source: 'step', id: step.dependsOn, role: 'firstFrame' }] : [])
  );
}

export function acceptsMedia(input: WorkflowInput, kind: Card['kind']) {
  if (input.role !== 'sound') return kind === 'image';
  return (
    kind !== 'image' &&
    Number.isFinite(input.from) &&
    input.from! >= 0 &&
    Number.isFinite(input.length) &&
    input.length! > 0
  );
}

/** Resolve results afresh just before submission. A deleted or missing input must never be omitted. */
export function resolveStepInputs(step: WorkflowStep, workflow: Workflow, project: ProjectState) {
  checkInputRoles(step, (step.config ?? workflow.config).provider);
  const references: Card[] = [];
  const sounds: { card: Card; from: number; length: number }[] = [];
  let firstFrame: Card | undefined;
  let lastFrame: Card | undefined;
  for (const input of stepInputs(step)) {
    const id =
      input.source === 'step'
        ? workflow.steps.find(parent => parent.id === input.id)?.outputCardId
        : input.id;
    const card = project.cards.find(card => card.id === id);
    if (!card || !readyMedia(card) || !acceptsMedia(input, card.kind))
      throw new Error('步骤输入素材不可用，请先恢复素材或重新绑定模板输入');
    if (input.role === 'firstFrame') firstFrame = card;
    if (input.role === 'lastFrame') lastFrame = card;
    if (input.role === 'reference') references.push(card);
    if (input.role === 'sound') sounds.push({ card, from: input.from!, length: input.length! });
  }
  return { firstFrame, lastFrame, sounds, references: step.inputs ? references : undefined };
}

export function sameConnection(a: Omit<AIConfig, 'key'>, b: AIConfig) {
  return (
    a.provider === b.provider &&
    typeof a.baseUrl === 'string' &&
    a.baseUrl.replace(/\/+$/, '') === b.baseUrl.replace(/\/+$/, '')
  );
}
