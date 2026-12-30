import { isProviderId } from '@frameout/shared';
import type {
  AIConfig,
  Card,
  ProjectState,
  Workflow,
  WorkflowInput,
  WorkflowStep,
} from '../../types';
import { defaults, loadProfiles } from '../../shell/settings/preferences';
import { DRAFT_LABEL } from '../canvas/card-links';
import { linkedTexts, withTexts } from '../canvas/text-links';
import { preferenceOnly, uid } from '../project/project';
import {
  readStoredValue,
  WORKFLOW_TEMPLATES_KEY,
  writeStoredValue,
} from '../project/desktop-storage';
import { checkInputRoles, readInput, readyMedia } from './workflow-inputs';
import { formatYuan } from './pricing';
import { batchPictures } from './batch-cast';
import { templateQuote, templateSettings } from './template-billing';

type Slot = { id: string; name: string; kind: 'image' | 'sound' | 'note' };
type TemplateStep = Required<
  Pick<WorkflowStep, 'id' | 'prompt' | 'mode' | 'inputs' | 'config' | 'textIds'>
>;
export interface WorkflowTemplate {
  id: string;
  name: string;
  slots: Slot[];
  steps: TemplateStep[];
}

const generated = (card: Card) => card.label === DRAFT_LABEL || Boolean(card.provider || card.job);

function modelConfig(card: Card, current: AIConfig) {
  const saved = card.job?.config ?? card.generationConfig;
  if (saved) return preferenceOnly(saved);
  // Older finished images recorded their model and size but not their whole request profile.
  const provider = isProviderId(card.provider) ? card.provider : current.provider;
  const fallback =
    provider === current.provider
      ? current
      : (loadProfiles().profiles[provider] ?? defaults(provider));
  if (!fallback.baseUrl) throw new Error('请先在 API 设置中连接这张旧素材的供应商，再保存模板');
  return preferenceOnly({
    ...fallback,
    imageModel: card.model || fallback.imageModel,
    imageSize: card.size || fallback.imageSize,
  });
}

/** Imported sources are always replaceable. A generated source can be a slot or a step. */
export function templateSources(cards: Card[], selection: string[]) {
  const used = new Set<string>();
  for (const card of cards) {
    if (!selection.includes(card.id) || !generated(card)) continue;
    const linked = [
      card.sourceId,
      card.lastFrameId,
      ...(card.referenceIds ?? []),
      ...(card.soundReferences ?? []).map(sound => sound.cardId),
    ];
    for (const id of linked) if (id) used.add(id);
  }
  return cards
    .filter(card => used.has(card.id))
    .map(card => ({
      id: card.id,
      name: card.name,
      optional: selection.includes(card.id) && generated(card),
    }));
}

export function captureTemplate(
  name: string,
  project: ProjectState,
  selection: string[],
  current: AIConfig,
  inputIds: readonly string[] = [],
): WorkflowTemplate {
  if (!name.trim()) throw new Error('请填写模板名称');
  const selected = project.cards.filter(
    card => selection.includes(card.id) && generated(card) && !inputIds.includes(card.id),
  );
  if (!selected.length || selected.length > 16)
    throw new Error('请在画布选择 1 到 16 张生成结果或待生成卡片');
  const slots: Slot[] = [];
  const steps: TemplateStep[] = [];
  const slotIds = new Map<string, string>();
  const outputIds = new Map(selected.map(card => [card.id, uid()]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function slot(kind: Slot['kind'], id: string, label: string) {
    const key = kind + '/' + id;
    if (!slotIds.has(key)) {
      const slotId = uid();
      slotIds.set(key, slotId);
      slots.push({ id: slotId, kind, name: label });
    }
    return slotIds.get(key)!;
  }
  function visit(card: Card) {
    if (visited.has(card.id)) return;
    if (visiting.has(card.id)) throw new Error('选区包含循环依赖，请检查卡片连线');
    visiting.add(card.id);
    const draft = card.label === DRAFT_LABEL;
    if (!draft && (!readyMedia(card) || !['image', 'video'].includes(card.kind)))
      throw new Error('请选择已完成的生成结果，或带提示词的待生成卡片');
    if (card.kind === 'video' && (!card.job || card.sourceId === undefined))
      throw new Error('这条视频没有完整的生成来源，无法保存为步骤');
    const mode = card.kind === 'video' ? 'video' : 'image';
    const config = modelConfig(card, current);
    const inputs: WorkflowInput[] = [];
    function link(
      role: WorkflowInput['role'],
      id: string,
      range?: { from: number; length: number },
    ) {
      const source = project.cards.find(item => item.id === id);
      if (!source || (role === 'sound' ? source.kind === 'image' : source.kind !== 'image'))
        throw new Error('「' + card.name + '」的输入已丢失或类型不匹配');
      const stepId = outputIds.get(id);
      if (stepId) visit(source);
      const inputId =
        stepId ||
        slot(role === 'sound' ? 'sound' : 'image', id, card.linkNames?.[id] || source.name);
      inputs.push({ role, source: stepId ? 'step' : 'card', id: inputId, ...range });
    }
    for (const id of card.referenceIds ?? []) link('reference', id);
    if (card.sourceId) link('firstFrame', card.sourceId);
    if (card.lastFrameId) link('lastFrame', card.lastFrameId);
    for (const sound of card.soundReferences ?? [])
      link('sound', sound.cardId, { from: sound.from, length: sound.length });
    checkInputRoles({ mode, inputs }, config.provider);
    const notes = linkedTexts(card, project.notes);
    if (notes.length !== (card.textIds?.length ?? 0))
      throw new Error('「' + card.name + '」的文字输入已丢失');
    const textIds = notes.map(note => slot('note', note.id, note.title));
    let prompt = (card.job?.prompt ?? card.prompt ?? '').trim();
    // A generated card stores the composed prompt. Detach its note prefix for rebinding.
    if (!draft && notes.length) {
      const prefix = withTexts('', notes);
      if (prompt === prefix) prompt = '';
      else if (prefix && prompt.startsWith(prefix + '\n\n'))
        prompt = prompt.slice(prefix.length).trimStart();
      else if (prefix)
        throw new Error(
          '「' + card.name + '」的关联便签已变更，无法还原原始提示词。请用新的待生成卡片保存模板',
        );
    }
    if (prompt.length > 4000 || (!prompt && !textIds.length))
      throw new Error('每步需有提示词或文字输入，提示词最多 4000 字');
    steps.push({ id: outputIds.get(card.id)!, mode, prompt, inputs, textIds, config });
    visiting.delete(card.id);
    visited.add(card.id);
  }
  selected.forEach(visit);
  if (inputIds.some(id => !slotIds.has('image/' + id) && !slotIds.has('sound/' + id)))
    throw new Error('请将要替换的输入连到至少一个生成步骤');
  return { id: uid(), name: name.trim().slice(0, 80), slots, steps };
}

export function slotChoices(slot: Slot, project: ProjectState) {
  if (slot.kind === 'note')
    return (project.notes ?? [])
      .filter(note => note.text.trim())
      .map(note => ({ id: note.id, name: note.title }));
  return project.cards.filter(
    card =>
      readyMedia(card) && (slot.kind === 'sound' ? card.kind !== 'image' : card.kind === 'image'),
  );
}

type Preview = {
  project: ProjectState;
  bindings: Record<string, string>;
  prompts: Record<string, string>;
};
function boundPrompt(
  step: Pick<WorkflowStep, 'id' | 'prompt' | 'textIds'>,
  { project, bindings, prompts }: Preview,
) {
  const textIds = (step.textIds ?? []).map(id => bindings[id]);
  const texts = textIds.flatMap(id => project.notes?.find(note => note.id === id) ?? []);
  return { textIds, text: withTexts(prompts[step.id] ?? step.prompt, texts) };
}

export function instantiateTemplate(
  template: WorkflowTemplate,
  bindings: Record<string, string>,
  prompts: Record<string, string>,
  project: ProjectState,
): Workflow {
  const bound = new Map<string, string>();
  for (const slot of template.slots) {
    const id = bindings[slot.id];
    if (!slotChoices(slot, project).some(item => item.id === id))
      throw new Error('请选择输入「' + slot.name + '」');
    bound.set(slot.id, id);
  }
  const ids = new Map(template.steps.map(step => [step.id, uid()]));
  const steps: WorkflowStep[] = template.steps.map(step => {
    const { textIds, text } = boundPrompt(step, { project, bindings, prompts });
    if (!text || text.length > 4000) throw new Error('每步的完整提示词需在 1 到 4000 字之间');
    return {
      id: ids.get(step.id)!,
      mode: step.mode,
      prompt: text,
      status: 'queued',
      config: templateSettings(preferenceOnly(step.config), step),
      textIds,
      inputs: step.inputs.map(input => ({
        ...input,
        id: (input.source === 'step' ? ids : bound).get(input.id)!,
      })),
    };
  });
  return {
    id: uid(),
    templateName: template.name,
    status: 'draft',
    createdAt: Date.now(),
    steps,
    events: [],
    config: steps[0].config!,
  };
}

/** Store recipes only. Original project/card identities, jobs, files and credentials are not copied. */
export function loadTemplates(): WorkflowTemplate[] {
  const raw = readStoredValue(WORKFLOW_TEMPLATES_KEY);
  return raw ? readTemplates(JSON.parse(raw)) : [];
}
function readTemplates(parsed: unknown): WorkflowTemplate[] {
  if (!Array.isArray(parsed)) throw new Error('本机模板库无法读取');
  return parsed.map((template: WorkflowTemplate) => {
    const bad = () => {
      throw new Error('本机模板数据不完整');
    };
    if (
      !template ||
      typeof template.id !== 'string' ||
      typeof template.name !== 'string' ||
      !Array.isArray(template.slots) ||
      !Array.isArray(template.steps) ||
      !template.steps.length ||
      template.steps.length > 16
    )
      return bad();
    const slots = template.slots.map(slot => {
      if (
        !slot ||
        typeof slot.id !== 'string' ||
        typeof slot.name !== 'string' ||
        !['image', 'sound', 'note'].includes(slot.kind)
      )
        return bad();
      return { id: slot.id, name: slot.name, kind: slot.kind };
    });
    const seen = new Set<string>();
    const steps = template.steps.map(step => {
      if (
        !step ||
        typeof step.id !== 'string' ||
        seen.has(step.id) ||
        typeof step.prompt !== 'string' ||
        !['image', 'video'].includes(step.mode) ||
        !isProviderId(step.config?.provider) ||
        !Array.isArray(step.inputs) ||
        !Array.isArray(step.textIds) ||
        !step.textIds.every(id => slots.some(s => s.kind === 'note' && s.id === id))
      )
        return bad();
      const inputs = step.inputs.map(raw => {
        const input = readInput(raw);
        if (
          !input ||
          !(input.source === 'step'
            ? seen.has(input.id)
            : slots.some(
                s => s.id === input.id && s.kind === (input.role === 'sound' ? 'sound' : 'image'),
              ))
        )
          return bad();
        return input;
      });
      seen.add(step.id);
      return {
        id: step.id,
        mode: step.mode,
        prompt: step.prompt,
        textIds: step.textIds,
        inputs,
        config: preferenceOnly(step.config),
      };
    });
    return { id: template.id, name: template.name, slots, steps };
  });
}

export async function storeTemplates(templates: WorkflowTemplate[]) {
  await writeStoredValue(WORKFLOW_TEMPLATES_KEY, JSON.stringify(readTemplates(templates)));
}

export function templatePrice(steps: WorkflowStep[], preview?: Preview) {
  let known = 0;
  let unknown = 0;
  for (const step of steps) {
    if (step.status === 'succeeded' || step.outputCardId) continue;
    const pictures =
      preview && step.mode === 'image' && step.config
        ? batchPictures(
            { ...step, prompt: boundPrompt(step, preview).text },
            preview.project.world,
            step.config,
            step.inputs?.filter(input => input.role === 'reference').length ?? 0,
          )
        : [];
    const price = pictures && templateQuote(step, pictures.length);
    if (price == null) unknown++;
    else known += price;
  }
  return (
    (known || !unknown ? '约 ' + formatYuan(known) : '') +
    (unknown ? (known ? '，另有 ' : '') + unknown + ' 步以供应商实际计价为准' : '')
  );
}
