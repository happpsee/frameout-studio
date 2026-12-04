import { displayProviderError } from './provider-error-text';
import { getLocale, msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ProjectState, StepStatus } from '../../types';
import type { useWorkflow } from './useWorkflow';
import { workflowEventText } from './workflow-event-text';
import SavedVersions from './SavedVersions';
import { referenceCards } from './consistency';
import PlanToSequence from './PlanToSequence';

type Props = {
  tab: 'workflow' | 'versions';
  onTab: (tab: 'workflow' | 'versions') => void;
  onClose: () => void;
  project: ProjectState;
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
  createCheckpoint: (name: string) => string;
  restoreCheckpoint: (id: string) => void;
  toast: (message: string) => void;
  selectCard: (id: string) => void;
  /** Appends cards to the sequence in order, as one undo step. */
  addToSequence: (ids: string[]) => void;
};
const statusNames = (): Record<StepStatus, string> => ({
  queued: msg('等待', 'Queued'),
  running: msg('进行中', 'Running'),
  paused: msg('待处理', 'Needs attention'),
  failed: msg('失败', 'Failed'),
  succeeded: msg('完成', 'Done'),
  cancelled: msg('已取消', 'Cancelled'),
});

export default function WorkflowPanel({
  tab,
  onTab,
  onClose,
  project,
  workflow,
  busy,
  createCheckpoint,
  restoreCheckpoint,
  toast,
  selectCard,
  addToSequence,
}: Props) {
  const [text, setText] = useState('');
  const referenceCount = referenceCards(project).length;
  const continuity = [
    project.consistency?.notes ? msg('统一设定', 'Shared notes') : '',
    referenceCount ? msg(`${referenceCount} 张参考图`, `reference images (${referenceCount})`) : '',
  ]
    .filter(Boolean)
    .join(msg('和', ' and '));
  const [withVideo, setWithVideo] = useState(false);
  const [name, setName] = useState('');
  const [retrying, setRetrying] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const run = project.workflow;
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (error) {
      toast(error instanceof Error ? error.message : msg('操作失败', 'Action failed'));
    }
  };

  return (
    <aside
      className="fo-work-panel"
      aria-label={msg('创作流程', 'Workflow')}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="fo-work-panel-head">
        <div>
          <span className="fo-eyebrow">{msg('按计划生成', 'Batch generation')}</span>
          <h2>{msg('把镜头一步步做出来', 'Build your shot plan')}</h2>
        </div>
        <button
          ref={closeRef}
          type="button"
          aria-label={msg('关闭创作流程', 'Close workflow')}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div
        className="fo-work-tabs"
        role="tablist"
        aria-label={msg('创作流程视图', 'Workflow view')}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'workflow'}
          onClick={() => onTab('workflow')}
        >
          {msg('镜头计划', 'Shot plan')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'versions'}
          onClick={() => onTab('versions')}
        >
          {msg('版本记录', 'Versions')} <span>{project.checkpoints?.length || 0}</span>
        </button>
      </div>
      <div
        className="fo-work-panel-body"
        role="tabpanel"
        aria-label={tab === 'workflow' ? msg('镜头计划', 'Shot plan') : msg('版本记录', 'Versions')}
      >
        {tab === 'workflow' ? (
          <>
            <form
              className="fo-plan-form"
              onSubmit={event => {
                event.preventDefault();
                attempt(() => workflow.plan(text, withVideo));
              }}
            >
              <label htmlFor="fo-plan-prompts">
                {msg('每一行，描述一个镜头', 'Describe one shot per line')}
              </label>
              <textarea
                id="fo-plan-prompts"
                value={text}
                onChange={event => setText(event.target.value)}
                rows={4}
                maxLength={32008}
                placeholder={msg(
                  '清晨，森林里一位探险者走向光线\n镜头拉近，树叶上的露水缓缓滑落',
                  'At dawn, an explorer walks toward the light in the forest.\nClose up as a dewdrop rolls off a leaf.',
                )}
                disabled={busy}
              />
              <label className="fo-plan-check">
                <input
                  type="checkbox"
                  checked={withVideo}
                  onChange={event => setWithVideo(event.target.checked)}
                  disabled={busy}
                />
                {msg('图片完成后，接着生成视频', 'Generate a video after each image')}
              </label>
              <button type="submit" className="fo-plan-preview" disabled={busy || !text.trim()}>
                {msg('预览计划', 'Preview plan')}
              </button>
              <p className="fo-work-note">
                {msg(
                  '最多 8 个镜头。先检查步骤，再开始调用已配置的生成服务。',
                  'Add up to 8 shots. Review the steps before sending them to your provider.',
                )}
              </p>
              {continuity && (
                <p className="fo-work-note fo-plan-continuity">
                  {msg('每个镜头都会使用', 'Each shot uses ')}
                  {continuity}
                  {msg(
                    '，可在输入框上方的「一致性」里修改。',
                    '. Edit this in Consistency above the prompt.',
                  )}
                </p>
              )}
            </form>
            {run && (
              <section className="fo-run" aria-label={msg('当前镜头计划', 'Current shot plan')}>
                <div className="fo-run-heading">
                  <h3>
                    {run.status === 'completed'
                      ? msg('镜头已就绪', 'Shots ready')
                      : run.status === 'running'
                        ? msg('正在制作镜头', 'Generating shots')
                        : msg('待执行的镜头计划', 'Planned shots')}
                  </h3>
                  <span>
                    {run.steps.filter(step => step.status === 'succeeded').length} /{' '}
                    {run.steps.length}
                  </span>
                </div>
                <ol className="fo-run-steps">
                  {run.steps.map((step, index) => {
                    const card = project.cards.find(item => item.id === step.outputCardId);
                    const canQuery = Boolean(
                      card?.job?.id && !['failed', 'cancelled'].includes(card.job.status),
                    );
                    return (
                      <li key={step.id} data-status={step.status}>
                        <div className="fo-step-number">
                          {step.status === 'succeeded' ? '✓' : String(index + 1).padStart(2, '0')}
                        </div>
                        <div className="fo-step-content">
                          <div className="fo-step-heading">
                            <strong>
                              {step.mode === 'image'
                                ? msg('生成图片', 'Generate image')
                                : msg('首帧生成视频', 'Animate first frame')}
                            </strong>
                            <span>{statusNames()[step.status]}</span>
                          </div>
                          <p>{step.prompt}</p>
                          {step.dependsOn && (
                            <small>
                              {msg('等待步骤', 'Waiting for the image from step')}{' '}
                              {run.steps.findIndex(parent => parent.id === step.dependsOn) + 1}{' '}
                              {msg('的图片完成', '')}
                            </small>
                          )}
                          {step.error && (
                            <p className="fo-step-error">{displayProviderError(step.error)}</p>
                          )}
                          {card && (
                            <button
                              type="button"
                              className="fo-inline-button"
                              onClick={() => selectCard(card.id)}
                            >
                              {msg('查看画布素材 ↗', 'View on canvas ↗')}
                            </button>
                          )}
                          {['paused', 'failed', 'cancelled'].includes(step.status) && !busy && (
                            <>
                              {canQuery ? (
                                <span className="fo-work-note">
                                  {msg(
                                    '开始计划后将继续查询原任务',
                                    'Starting the plan resumes polling the original task.',
                                  )}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="fo-inline-button"
                                  onClick={() => setRetrying(step.id)}
                                >
                                  {msg('重新生成此步骤', 'Regenerate step')}
                                </button>
                              )}
                              {retrying === step.id && (
                                <div className="fo-work-confirm">
                                  <p>
                                    {msg(
                                      '请先核对供应商的提交记录。重新生成会发起新请求，可能再次计费。',
                                      'Check the original submission with your provider. Regenerating sends a new request and may incur another charge.',
                                    )}
                                  </p>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      workflow.retry(step.id);
                                      setRetrying(null);
                                    }}
                                  >
                                    {msg('确认重新生成', 'Confirm regeneration')}
                                  </button>
                                  <button type="button" onClick={() => setRetrying(null)}>
                                    {msg('返回', 'Back')}
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <PlanToSequence run={run} project={project} onAdd={addToSequence} toast={toast} />
                {workflow.running ? (
                  <button type="button" className="fo-plan-start" onClick={workflow.pause}>
                    {msg('暂停计划', 'Pause plan')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="fo-plan-start"
                    disabled={busy || run.status === 'completed'}
                    onClick={() => {
                      void workflow.start();
                    }}
                  >
                    {run.status === 'completed'
                      ? msg('镜头已全部完成', 'All shots complete')
                      : run.status === 'draft'
                        ? msg('保存版本并开始生成', 'Save version and generate')
                        : msg('继续未完成的计划', 'Resume unfinished plan')}
                  </button>
                )}
                <p className="fo-work-note">
                  {msg(
                    '暂停会停止本页等待，已提交的任务仍可能在供应商执行。刷新后由你手动继续。',
                    'Pausing stops local polling. Submitted tasks may still run at your provider. Resume manually after a refresh.',
                  )}
                </p>
                <details className="fo-run-events">
                  <summary>
                    {msg('执行记录', 'Activity')} <span>{run.events.length}</span>
                  </summary>
                  <ol>
                    {run.events
                      .slice()
                      .reverse()
                      .map(event => (
                        <li key={event.id}>
                          <time>
                            {new Date(event.at).toLocaleTimeString(getLocale(), { hour12: false })}
                          </time>
                          <span>
                            {event.stepId
                              ? msg(
                                  `步骤 ${run.steps.findIndex(step => step.id === event.stepId) + 1} · `,
                                  `Step ${run.steps.findIndex(step => step.id === event.stepId) + 1} · `,
                                )
                              : ''}
                            {workflowEventText(event.message)}
                          </span>
                        </li>
                      ))}
                  </ol>
                </details>
              </section>
            )}
          </>
        ) : (
          <>
            <form
              className="fo-version-form"
              onSubmit={event => {
                event.preventDefault();
                attempt(() => {
                  createCheckpoint(name);
                  setName('');
                  toast(msg('版本已保留', 'Version saved'));
                });
              }}
            >
              <label htmlFor="fo-version-name">
                {msg('保留当前的编排', 'Save the current arrangement')}
              </label>
              <div>
                <input
                  id="fo-version-name"
                  value={name}
                  maxLength={80}
                  onChange={event => setName(event.target.value)}
                  placeholder={msg('例如 雨夜版第一稿', 'e.g. Rainy night, first cut')}
                />
                <button type="submit" disabled={busy}>
                  {msg('保存版本', 'Save version')}
                </button>
              </div>
            </form>
            <p className="fo-work-note">
              {msg(
                '保留最近 8 个版本，包含素材位置、镜头顺序和时长。生成计划开始前会自动保存一次。',
                'Keeps the latest 8 versions, including asset positions, shot order and duration. A version is saved before each plan starts.',
              )}
            </p>
            {!project.checkpoints?.length && (
              <div className="fo-version-empty">
                {msg('给现在的想法留个位置。', 'Save a version of your canvas.')}
                <br />
                {msg('之后可以回来比较和调整。', 'Come back later to compare and refine it.')}
              </div>
            )}
            <SavedVersions
              project={project}
              busy={busy}
              restoring={restoring}
              onSelect={setRestoring}
              onRestore={id =>
                attempt(() => {
                  restoreCheckpoint(id);
                  setRestoring(null);
                  toast(
                    msg(
                      '已恢复版本，当前编排也已备份',
                      'Version restored. Your previous arrangement was backed up.',
                    ),
                  );
                })
              }
            />
          </>
        )}
      </div>
    </aside>
  );
}
