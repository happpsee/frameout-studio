import { msg } from '../../i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProjectState } from '../../types';
import ArchiveDialog from './ArchiveDialog';
import { displayProjectTitle } from './project';
import { projectLayout } from './project-layout';
import { downloadProjectBackup, type BackupProgress } from './project-backup';
import './backup-progress.css';

function downloadLayout(project: ProjectState) {
  const { layout, placeholders } = projectLayout(project);
  const data = JSON.stringify(
    { ...layout, exportedAt: new Date().toISOString() },
    (key, value) => (/^(?:key|apiKey|authorization)$/i.test(key) ? undefined : value),
    2,
  );
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.title || 'frameout'}-项目.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (!placeholders) return msg('项目结构已开始下载。', 'Project JSON download started.');
  return msg(
    `项目结构已开始下载。已为 ${placeholders} 个临时素材保留位置和剪辑。要保留原文件，请下载完整备份。`,
    `Project JSON download started. Edits are preserved with placeholders for ${placeholders} temporary ${placeholders === 1 ? 'file' : 'files'}. Download a complete backup to keep the media.`,
  );
}

type Format = 'backup' | 'json';
type Step = 'preparing' | BackupProgress;
type State =
  | { status: 'running'; format: Format; step?: Step }
  | { status: 'saved' | 'cancelled' | 'failed'; format: Format; message: string };

function Progress({ step, format }: { step: Step; format: Format }) {
  if (step === 'preparing')
    return (
      <p role="status">
        {format === 'json'
          ? msg('正在准备 JSON…', 'Preparing JSON…')
          : msg('正在等待项目素材就绪…', 'Waiting for project media…')}
      </p>
    );
  const { name, completed, total, phase } = step;
  const label = msg('已处理素材', 'Media processed');
  const task = {
    preview: msg('正在读取封面', 'Reading preview'),
    reading: msg('正在读取', 'Reading'),
    checking: msg('正在校验', 'Verifying'),
    packing: msg('正在打包…', 'Creating backup…'),
  }[phase];
  return (
    <div className="fo-backup-progress">
      {total > 0 && (
        <>
          <div>
            <span>{label}</span>
            <strong>
              {completed} / {total}
            </strong>
          </div>
          <progress aria-label={label} max={total} value={completed} />
        </>
      )}
      <small role="status" title={name}>
        {task}
        {name && ' · ' + name}
      </small>
    </div>
  );
}

export default function ProjectBackupDialog({
  title,
  getProject,
  onClose,
}: {
  title: string;
  getProject: () => Promise<ProjectState>;
  onClose: () => void;
}) {
  const current = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>();
  const busy = state?.status === 'running';
  const retry = state?.status === 'failed' || state?.status === 'cancelled' ? state.format : null;
  useLayoutEffect(() => () => current.current?.abort(), []);

  function cancel() {
    if (!current.current || !busy) return;
    current.current.abort();
    current.current = null;
    setState({
      status: 'cancelled',
      format: state.format,
      message:
        state.format === 'backup'
          ? msg('备份已取消。', 'Backup cancelled.')
          : msg('导出已取消。', 'Export cancelled.'),
    });
  }

  async function save(format: Format) {
    if (current.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setState({ status: 'running', format });
    // Skip the progress panel for instant downloads and sample fast-changing file names.
    let latest: Step;
    let timer: number | undefined;
    function showProgress(step: Step) {
      latest = step;
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) setState({ status: 'running', format, step: latest });
      }, 180);
    }
    showProgress('preparing');
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    try {
      const project = await getProject();
      signal.throwIfAborted();
      let message: string;
      if (format === 'backup') {
        await downloadProjectBackup(project, { signal, onProgress: showProgress });
        message = msg('备份文件已开始下载。', 'Backup download started.');
      } else message = downloadLayout(project);
      if (!signal.aborted) setState({ status: 'saved', format, message });
    } catch (cause) {
      if (!signal.aborted)
        setState({
          status: 'failed',
          format,
          message:
            cause instanceof Error
              ? cause.message
              : msg('导出失败，请重试。', 'Export failed. Try again.'),
        });
    } finally {
      clearTimeout(timer);
      if (current.current === controller) current.current = null;
    }
  }

  const name = displayProjectTitle(title);
  return (
    <ArchiveDialog
      title={msg('备份项目', 'Back up project')}
      busy={false}
      onClose={() => {
        current.current?.abort();
        onClose();
      }}
    >
      <p>
        {msg(
          `将「${name}」的画布、剪辑和素材打包为 .frameout 文件。在另一台设备的项目列表中选择「恢复项目」即可继续编辑。`,
          `Save the canvas, edits and media for “${name}” in a .frameout file. Choose Restore project in the project list to keep editing on another device.`,
        )}
      </p>
      {state && !busy && (
        <p role={state.status === 'failed' ? 'alert' : 'status'}>{state.message}</p>
      )}
      {busy && state.step ? (
        <>
          <Progress step={state.step} format={state.format} />
          <footer>
            <button type="button" className="fo-backup-cancel" onClick={cancel}>
              {state.format === 'backup'
                ? msg('取消备份', 'Cancel backup')
                : msg('取消导出', 'Cancel export')}
            </button>
          </footer>
        </>
      ) : (
        <footer>
          <button
            type="button"
            className="fo-text-button"
            disabled={busy}
            onClick={() => void save('json')}
          >
            {retry === 'json'
              ? msg('重新导出 JSON', 'Retry JSON export')
              : msg('仅导出结构 JSON', 'Export project structure as JSON')}
          </button>
          <button
            type="button"
            className="fo-primary-button"
            disabled={busy}
            onClick={() => void save('backup')}
          >
            {retry === 'backup'
              ? msg('重新备份', 'Retry backup')
              : msg('下载完整备份', 'Download complete backup')}
          </button>
        </footer>
      )}
    </ArchiveDialog>
  );
}
