import { msg } from '../../i18n';
import { useState } from 'react';
import type { Card, ProjectState, Workflow, WorkflowStep } from '../../types';
import type { useWorkflow } from './useWorkflow';
import {
  captureTemplate,
  loadTemplates,
  slotChoices,
  storeTemplates,
  type WorkflowTemplate,
} from './workflow-templates';

type Props = {
  project: ProjectState;
  selectedCardIds: string[];
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
};

function savedMessage(cards: Card[], selected: string[]) {
  const legacy = cards.some(
    card =>
      selected.includes(card.id) &&
      card.kind === 'image' &&
      card.provider &&
      !card.generationConfig &&
      !card.job,
  );
  return legacy
    ? '模板已保存。旧图片缺少的参数已按本机配置补齐，请在生成前核对。'
    : '模板已保存，可在其他项目打开';
}

export default function WorkflowTemplateLibrary({
  project,
  selectedCardIds,
  workflow,
  busy,
}: Props) {
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState('');
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const template = templates.find(item => item.id === selected);
  function choose(id: string) {
    setSelected(id);
    setBindings({});
    setPrompts({});
    setNotice('');
  }
  async function save() {
    setSaving(true);
    try {
      const captured = captureTemplate(name, project, selectedCardIds, workflow.config);
      const next = [...loadTemplates(), captured];
      await storeTemplates(next);
      setTemplates(next);
      choose(captured.id);
      setName('');
      setNotice(savedMessage(project.cards, selectedCardIds));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '无法保存模板');
    } finally {
      setSaving(false);
    }
  }
  return (
    <details
      className="fo-template-library"
      onToggle={event => {
        if (!event.currentTarget.open) return;
        try {
          setTemplates(loadTemplates());
        } catch {
          setNotice('本机模板库无法读取');
        }
      }}
    >
      <summary>{msg('工作流模板', 'Workflow templates')}</summary>
      <form
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        <label htmlFor="fo-template-name">将画布选区保存为模板</label>
        <div className="fo-template-save">
          <input
            id="fo-template-name"
            value={name}
            maxLength={80}
            onChange={event => setName(event.target.value)}
            placeholder="模板名称"
          />
          <button
            type="submit"
            className="fo-plan-preview"
            disabled={busy || saving || !selectedCardIds.length || !name.trim()}
          >
            保存选区
          </button>
        </div>
        <p className="fo-work-note">
          在画布多选生成步骤。连入选区的图片、声音和便签可在复用时更换。
        </p>
      </form>
      <label htmlFor="fo-template-picker">本机模板</label>
      <select
        id="fo-template-picker"
        value={selected}
        onChange={event => choose(event.target.value)}
      >
        <option value="">{templates.length ? '选择模板' : '暂无模板'}</option>
        {templates.map(item => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {template && (
        <form
          onSubmit={event => {
            event.preventDefault();
            try {
              workflow.prepareTemplate(template, bindings, prompts);
              setNotice('计划已预览，请在下方核对费用和步骤后开始生成');
            } catch (error) {
              setNotice(error instanceof Error ? error.message : '模板无法使用');
            }
          }}
        >
          {template.slots.map(slot => (
            <label key={slot.id}>
              {slot.name} · {{ image: '图片输入', sound: '声音输入', note: '文字输入' }[slot.kind]}
              <select
                required
                value={bindings[slot.id] ?? ''}
                onChange={event => setBindings({ ...bindings, [slot.id]: event.target.value })}
              >
                <option value="">从当前项目选择</option>
                {slotChoices(slot, project).map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {template.steps.map((step, index) => (
            <label key={step.id}>
              步骤 {index + 1} · {step.mode === 'image' ? '图片提示词' : '视频提示词'}
              <textarea
                rows={2}
                maxLength={4000}
                required={!step.textIds.length}
                value={prompts[step.id] ?? step.prompt}
                onChange={event => setPrompts({ ...prompts, [step.id]: event.target.value })}
              />
            </label>
          ))}
          <button type="submit" className="fo-plan-preview" disabled={busy}>
            {project.workflow && project.workflow.status !== 'completed'
              ? '替换当前计划并预览'
              : '预览模板计划'}
          </button>
        </form>
      )}
      {notice && (
        <p role="status" className="fo-work-note">
          {notice}
        </p>
      )}
    </details>
  );
}

const inputLabels = {
  firstFrame: '首帧',
  lastFrame: '尾帧',
  reference: '参考图',
  sound: '参考声音',
};
export function WorkflowStepInputs({
  step,
  run,
  cards,
}: {
  step: WorkflowStep;
  run: Workflow;
  cards: Card[];
}) {
  const config = step.config;
  const parameters =
    config &&
    (step.mode === 'image'
      ? [config.imageModel, config.imageSize]
      : [config.videoModel, config.duration + ' 秒', config.videoRatio, config.resolution]);
  const stepNumber = (id: string) => run.steps.findIndex(parent => parent.id === id) + 1;
  return (
    <>
      {config && (
        <small>
          {config.provider} · {parameters?.filter(Boolean).join(' · ')}
        </small>
      )}
      {step.dependsOn && <small>首帧来自步骤 {stepNumber(step.dependsOn)}</small>}
      {step.inputs?.map((input, index) => (
        <small key={index}>
          {inputLabels[input.role]} ·{' '}
          {input.source === 'step'
            ? '步骤 ' + stepNumber(input.id)
            : cards.find(card => card.id === input.id)?.name || '素材缺失'}
        </small>
      ))}
    </>
  );
}
