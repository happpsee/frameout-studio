// 剪辑助手: a line under the timeline tools where the user says how to change the film.
import { current } from 'immer';
import { useState, type FormEvent } from 'react';
import type { AIConfig, ProjectState, UpdateProject } from '../../types';
import { applyOperations } from '../agent/edit-project';
import { needsConfirm, planEdit, type EditPlan } from './edit-assistant';

const EXAMPLES = '比如：第 3 镜剪到 3 秒 · 所有镜头淡入淡出 0.5 秒 · 去掉第 2 镜';

export default function EditAssistant({
  project,
  update,
  config,
  toast,
}: {
  project: ProjectState;
  update: UpdateProject;
  config: AIConfig;
  toast: (message: string) => void;
}) {
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<EditPlan | null>(null);

  const apply = (ready: EditPlan) => {
    try {
      // Made against the film as it is now; one undo step takes it all back.
      update(draft => applyOperations(current(draft), ready.operations).draft);
      toast(`${ready.reply || '改好了'} · 不满意可以撤销`);
      setRequest('');
    } catch (error) {
      toast(error instanceof Error ? error.message : '没有改动');
    }
    setPlan(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!request.trim() || busy) return;
    setBusy(true);
    try {
      const next = await planEdit({ config, project, request: request.trim() });
      if (needsConfirm(next.operations)) setPlan(next);
      else apply(next);
    } catch (error) {
      toast(error instanceof Error ? error.message : '剪辑助手没有成功');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fo-edit-assistant">
      <form onSubmit={event => void submit(event)}>
        <input
          value={request}
          disabled={busy}
          placeholder={`跟剪辑助手说怎么改，${EXAMPLES}`}
          aria-label="剪辑助手"
          maxLength={300}
          onChange={event => setRequest(event.target.value)}
          onKeyDown={event => event.stopPropagation()}
        />
        <button type="submit" disabled={busy || !request.trim()}>
          {busy ? '正在想…' : '改'}
        </button>
      </form>
      {plan && (
        <div className="fo-edit-plan" role="dialog" aria-label="确认改动">
          {plan.reply && <p>{plan.reply}</p>}
          <ol>
            {plan.lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ol>
          <div>
            <button type="button" onClick={() => setPlan(null)}>
              取消
            </button>
            <button type="button" className="is-primary" onClick={() => apply(plan)}>
              照这样改
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
