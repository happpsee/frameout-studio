import { msg } from '../../i18n';
import { useState } from 'react';
import type { ProjectState } from '../../types';
import ArchiveDialog from './ArchiveDialog';
import { serializeProject } from './project';
import { downloadProjectBackup } from './project-backup';

function downloadLayout(project: ProjectState) {
  const data = JSON.stringify(
    { ...serializeProject(project), exportedAt: new Date().toISOString() },
    (key, value) => (/^(?:key|apiKey|authorization)$/i.test(key) ? undefined : value),
    2,
  );
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.title || 'frameout'}-项目.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function save(withMedia: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage(withMedia ? '正在收集项目素材…' : '正在准备 JSON…');
    try {
      const project = await getProject();
      if (withMedia) await downloadProjectBackup(project);
      else downloadLayout(project);
      setMessage(withMedia ? '备份文件已开始下载。' : '项目结构已开始下载。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败，请重试。');
      setMessage('');
    } finally {
      setBusy(false);
    }
  }
  return (
    <ArchiveDialog title={msg('备份项目', 'Back up project')} busy={busy} onClose={onClose}>
      <p>
        把「{title}
        」的画布、剪辑和素材一起保存。在另一台设备的项目列表中点「恢复项目」即可继续编辑。
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <footer>
        <button
          type="button"
          className="fo-text-button"
          disabled={busy}
          onClick={() => void save(false)}
        >
          {msg('仅导出结构 JSON', 'Export project structure as JSON')}
        </button>
        <button
          type="button"
          className="fo-primary-button"
          disabled={busy}
          onClick={() => void save(true)}
        >
          {msg('下载完整备份', 'Download complete backup')}
        </button>
      </footer>
    </ArchiveDialog>
  );
}
