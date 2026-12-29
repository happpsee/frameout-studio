import { useLayoutEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { CanvasImportSummary } from '../../core/project/foreign-canvas';
import ArchiveDialog from '../../core/project/ArchiveDialog';
import {
  importProjectBackup,
  PROJECT_BACKUP_ACCEPT,
  type RestoreProgress,
} from '../../core/project/project-backup';
import Icon from '../../ui/Icon';
import '../../core/project/backup-progress.css';

type Step = RestoreProgress | { phase: 'cancelling' };
type RestoreState =
  | { kind: 'loading'; name: string; step: Step }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string }
  | { kind: 'missing'; projectId: string; count: number; summary?: CanvasImportSummary };

function locked(step: Step) {
  return step.phase === 'committing' || step.phase === 'cleaning' || step.phase === 'cancelling';
}

export default function RestoreProjectButton({
  onOpenProject,
}: {
  onOpenProject: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<{ controller: AbortController; locked: boolean } | null>(null);
  const [state, setState] = useState<RestoreState | null>(null);
  const loading = state?.kind === 'loading';
  const pick = () => {
    if (!active.current) input.current?.click();
  };
  useLayoutEffect(
    () => () => {
      const run = active.current;
      active.current = null;
      if (run && !run.locked) run.controller.abort();
    },
    [],
  );

  function cancel() {
    const run = active.current;
    if (!run || run.locked || !loading) return;
    run.locked = true;
    run.controller.abort();
    setState({ ...state, step: { phase: 'cancelling' } });
  }

  async function restore(file: File) {
    if (active.current) return;
    const run = { controller: new AbortController(), locked: false };
    active.current = run;
    const { signal } = run.controller;
    let percent = -1;
    function progress(step: RestoreProgress) {
      if (active.current !== run || (signal.aborted && step.phase !== 'cleaning')) return;
      // Block even an event arriving between the commit starting and React updating the button.
      run.locked = locked(step);
      if (step.phase === 'checking') {
        const next = Math.floor((100 * step.completed) / step.total);
        if (percent === next) return;
        percent = next;
      }
      setState({ kind: 'loading', name: file.name, step });
    }
    try {
      const result = await importProjectBackup(file, { signal, onProgress: progress });
      if (active.current !== run) return;
      if (result.missingMedia || result.canvasImport) {
        setState({
          kind: 'missing',
          projectId: result.project.id,
          count: result.missingMedia,
          summary: result.canvasImport,
        });
      } else {
        setState(null);
        onOpenProject(result.project.id);
      }
    } catch (cause) {
      if (active.current !== run) return;
      if (signal.aborted && cause === signal.reason) setState({ kind: 'cancelled' });
      else
        setState({
          kind: 'error',
          message:
            cause instanceof Error
              ? cause.message
              : msg(
                  '读取失败，请重新选择备份文件。',
                  'Could not read the backup. Choose a different file.',
                ),
        });
    } finally {
      if (active.current === run) active.current = null;
    }
  }
  return (
    <>
      <button
        type="button"
        className="fo-text-button fo-lobby-restore"
        onClick={pick}
        disabled={loading}
        aria-label={msg('恢复项目', 'Restore project')}
        title={msg(
          '恢复 FRAMEOUT 备份，或导入 Tapnow Studio 及 BeefTV 中转画布 JSON',
          'Restore a FRAMEOUT backup or import a Tapnow Studio or BeefTV canvas JSON file',
        )}
      >
        <Icon name="upload" />
        <span>{msg('恢复项目', 'Restore project')}</span>
      </button>
      <input
        ref={input}
        hidden
        type="file"
        disabled={loading}
        aria-label={msg('选择项目备份', 'Choose a project backup')}
        accept={PROJECT_BACKUP_ACCEPT}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void restore(file);
        }}
      />
      {state && (
        <ArchiveDialog
          title={msg('恢复项目', 'Restore project')}
          busy={loading && locked(state.step)}
          onClose={() => (loading ? cancel() : setState(null))}
        >
          {loading && <RestoreStatus name={state.name} step={state.step} onCancel={cancel} />}
          {(state.kind === 'error' || state.kind === 'cancelled') && (
            <>
              {state.kind === 'error' ? (
                <p role="alert">{state.message}</p>
              ) : (
                <p role="status">
                  {msg('恢复已取消，未创建新项目。', 'Restore cancelled. No project was created.')}
                </p>
              )}
              <footer>
                <button type="button" className="fo-primary-button" onClick={pick}>
                  {msg('重新选择文件', 'Choose another file')}
                </button>
              </footer>
            </>
          )}
          {state.kind === 'missing' && (
            <Restored
              state={state}
              onOpen={() => {
                onOpenProject(state.projectId);
                setState(null);
              }}
            />
          )}
        </ArchiveDialog>
      )}
    </>
  );
}

function Restored({
  state,
  onOpen,
}: {
  state: Extract<RestoreState, { kind: 'missing' }>;
  onOpen: () => void;
}) {
  return (
    <>
      {state.summary && <CanvasSummary summary={state.summary} />}
      {state.count > 0 && (
        <p role="status">
          {msg(
            `已保留 ${state.count} 个缺少原文件的素材位置，需要重新导入素材。`,
            state.count === 1
              ? 'A placeholder was kept for one missing file. Import the original file again.'
              : `Placeholders were kept for ${state.count} missing files. Import the original files again.`,
          )}
        </p>
      )}
      <footer>
        <button type="button" className="fo-primary-button" onClick={onOpen}>
          {msg('打开恢复的项目', 'Open restored project')}
        </button>
      </footer>
    </>
  );
}

function RestoreStatus({
  name,
  step,
  onCancel,
}: {
  name: string;
  step: Step;
  onCancel: () => void;
}) {
  const label = {
    reading: msg('正在读取备份…', 'Reading backup…'),
    checking: msg('正在校验素材', 'Verifying media'),
    restoring: msg('正在恢复素材', 'Restoring media'),
    committing: msg('正在保存新项目，请稍候…', 'Saving the new project…'),
    cancelling: msg('正在取消恢复，请稍候…', 'Cancelling restore…'),
    cleaning: msg('正在清理本次新增的素材…', 'Removing newly imported media…'),
  }[step.phase];
  const task =
    step.phase === 'restoring'
      ? step.name
      : msg(
          '校验完成后将恢复到新项目。',
          'Once verified, the media will be restored into a new project.',
        );
  return (
    <>
      <p>
        {msg(
          `从「${name}」恢复到新项目，现有项目不会被覆盖。`,
          `Restore “${name}” into a new project. Existing projects will stay unchanged.`,
        )}
      </p>
      {'completed' in step ? (
        <div className="fo-backup-progress">
          <div>
            <span>{label}</span>
            <strong>
              {step.phase === 'checking'
                ? `${Math.floor((100 * step.completed) / step.total)}%`
                : `${step.completed} / ${step.total}`}
            </strong>
          </div>
          <progress aria-label={label} value={step.completed} max={step.total} />
          <small role="status" title={task}>
            {task}
          </small>
        </div>
      ) : (
        <p role="status">{label}</p>
      )}
      <footer>
        <button
          type="button"
          className="fo-backup-cancel"
          disabled={locked(step)}
          onClick={onCancel}
        >
          {msg('取消恢复', 'Cancel restore')}
        </button>
      </footer>
    </>
  );
}

function CanvasSummary({ summary: s }: { summary: CanvasImportSummary }) {
  const skipped =
    s.skippedNodes.slice(0, 8).join(msg('、', ', ')) + (s.skippedNodes.length > 8 ? '…' : '');
  return (
    <section aria-label={msg('画布导入结果', 'Canvas import results')}>
      <p role="status">
        {msg(
          `已从 ${s.format} 建立新项目，包含 ${s.cards} 张素材卡、${s.notes} 张文字卡和 ${s.links} 条连线。`,
          `Imported a new project from ${s.format} with ${s.cards} media cards, ${s.notes} text cards and ${s.links} links.`,
        )}
      </p>
      {s.remote > 0 && (
        <p>
          {msg(
            `${s.remote} 个素材使用外部链接，打开预览需要网络。`,
            `${s.remote} linked media files need an internet connection to preview.`,
          )}
        </p>
      )}
      {s.skippedNodes.length > 0 && (
        <p>
          {msg(
            `未导入 ${s.skippedNodes.length} 个节点（${skipped}）。`,
            `Skipped ${s.skippedNodes.length} nodes (${skipped}).`,
          )}
        </p>
      )}
      {s.skippedLinks > 0 && (
        <p>
          {msg(
            `${s.skippedLinks} 条连线的端点或连接方式无法还原。`,
            `Could not restore ${s.skippedLinks} links.`,
          )}
        </p>
      )}
      {s.shortenedNotes > 0 && (
        <p>
          {msg(
            `${s.shortenedNotes} 段文字超出文字卡长度，已截短。`,
            `Shortened ${s.shortenedNotes} text cards to fit the length limit.`,
          )}
        </p>
      )}
    </section>
  );
}
