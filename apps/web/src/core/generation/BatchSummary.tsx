import { useState } from 'react';
import type { ProjectState, Workflow } from '../../types';
import { formatYuan } from './pricing';
import { failedBatchSteps, inspectBatch } from './batch-check';

export default function BatchSummary({
  run,
  project,
  busy,
  setBudget,
  retry,
}: {
  run: Workflow;
  project: ProjectState;
  busy: boolean;
  setBudget: (amount: number | undefined) => void;
  retry: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const { issues, waiting, known, unknown, pending } = inspectBatch(run, project);
  const failed = failedBatchSteps(run, project);
  if (run.status === 'completed') return null;
  return (
    <div className="fo-batch-summary">
      {run.templateName && <strong>模板「{run.templateName}」</strong>}
      <p>
        {pending} 步待提交 · 已知报价合计 {formatYuan(known)}
        {unknown > 0 && ` · ${unknown} 步暂无报价`}
      </p>
      <label>
        本批预估限额（元）
        <input
          type="number"
          min={0}
          step="0.01"
          disabled={busy}
          placeholder="不限"
          value={run.budgetYuan ?? ''}
          onChange={event => setBudget(event.target.value ? event.target.valueAsNumber : undefined)}
        />
      </label>
      {run.budgetYuan !== undefined && <p>点击开始时会锁定本批图片的参考素材，直到步骤完成。</p>}
      {issues.length > 0 && (
        <ul aria-label="生成前待处理" role="alert">
          {issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {waiting.length > 0 && <p>{waiting.join('、')}，暂缓步骤不计入本批估价。</p>}
      {failed.length > 0 &&
        !busy &&
        (confirm ? (
          <>
            <p>
              核对供应商记录后，将 {failed.length}{' '}
              个失败步骤放回队列。再次开始计划会提交新的计费请求。
            </p>
            <button
              type="button"
              className="fo-inline-button"
              onClick={() => {
                retry();
                setConfirm(false);
              }}
            >
              确认加入重试队列
            </button>
            <button type="button" className="fo-inline-button" onClick={() => setConfirm(false)}>
              取消
            </button>
          </>
        ) : (
          <button type="button" className="fo-inline-button" onClick={() => setConfirm(true)}>
            批量重试失败项（{failed.length}）
          </button>
        ))}
    </div>
  );
}
