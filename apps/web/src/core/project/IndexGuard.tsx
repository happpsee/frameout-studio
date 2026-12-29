import { type ReactNode, useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { isDesktop, storageBridge } from '../../platform';
import Icon from '../../ui/Icon';
import { downloadFile } from '../../ui/download-file';
import { originalIndexBytes, PROJECTS_INDEX_KEY, readStoredValue } from './desktop-storage';
import { type IndexProblem, projectIndexProblem, unavailableStorageMessage } from './index-problem';
import './index-guard.css';

function message(problem: IndexProblem) {
  if (problem === 'newer')
    return msg(
      '这个列表由更新版本的 FRAMEOUT 创建。请升级应用后重试。',
      'A newer version of FRAMEOUT created this list. Update the app and try again.',
    );
  if (problem === 'unavailable') return unavailableStorageMessage();
  if (isDesktop())
    return msg(
      '项目列表文件不完整或格式异常。请从备份恢复应用数据目录中的列表文件后重试。',
      'The list file is incomplete or damaged. Restore it in the app data folder from a backup, then retry.',
    );
  return storageBridge()
    ? msg(
        '服务器上的项目列表不完整或格式异常。请联系管理员恢复列表后重试。',
        'The project list on the server is incomplete or damaged. Ask your administrator to restore it, then retry.',
      )
    : msg(
        '浏览器里的项目列表不完整或格式异常。请保留原件，勿清除网站数据。恢复列表后可重试。',
        'This browser’s project list is incomplete or damaged. Keep a copy and avoid clearing site data. Retry after restoring the list.',
      );
}

function Recovery({ problem, retry }: { problem: IndexProblem; retry: () => boolean }) {
  const [status, setStatus] = useState('');
  const download = () => {
    try {
      const file = originalIndexBytes() ?? readStoredValue(PROJECTS_INDEX_KEY);
      if (file === null) throw new Error();
      downloadFile(
        new Blob([file], { type: 'application/octet-stream' }),
        PROJECTS_INDEX_KEY + '.json',
      );
      setStatus(msg('已请求下载列表原件。', 'Requested a download of the original list.'));
    } catch {
      setStatus(
        msg(
          '下载失败，请检查浏览器或应用的下载权限。',
          'Download failed. Check download permissions.',
        ),
      );
    }
  };
  return (
    <main className="fo-studio fo-index-recovery">
      <section aria-labelledby="index-heading">
        <div className="fo-index-brand">FRAMEOUT</div>
        <h1 id="index-heading">{msg('项目列表读取失败', 'Could not read the project list')}</h1>
        <p role="alert">{message(problem)}</p>
        {problem !== 'unavailable' && (
          <div className="fo-index-file">
            <Icon name="folder" />
            <div>
              <strong>
                {PROJECTS_INDEX_KEY}
                {isDesktop() ? '.data' : ''}
              </strong>
              <small>
                {msg(
                  '仅下载列表文件，不会导出画布或素材。',
                  'Downloads only the list file, without canvases or media.',
                )}
              </small>
            </div>
          </div>
        )}
        <p>
          {msg(
            '原有列表和项目文件未被覆盖。',
            'Your project list and files have not been overwritten.',
          )}
        </p>
        <div className="fo-index-actions">
          {problem !== 'unavailable' && (
            <button type="button" className="fo-text-button" onClick={download}>
              <Icon name="download" />
              {msg('下载列表原件', 'Download original list')}
            </button>
          )}
          <button
            type="button"
            className="fo-primary-button"
            autoFocus
            onClick={() => {
              if (!retry())
                setStatus(
                  msg(
                    '仍然无法读取项目列表。请确认已恢复正确的列表。',
                    'The list is still unreadable. Check that it has been restored.',
                  ),
                );
            }}
          >
            {msg('重试', 'Retry')}
          </button>
        </div>
        {status && <small role="status">{status}</small>}
      </section>
    </main>
  );
}

/** Guard every entry point before the lobby, old URLs or the agent can mutate the library. */
export default function IndexGuard({ children }: { children: (blocked: boolean) => ReactNode }) {
  const [problem, setProblem] = useState(projectIndexProblem);
  const [started, setStarted] = useState(!problem);
  const refresh = () => {
    const current = projectIndexProblem();
    setProblem(current);
    if (!current) setStarted(true);
    return !current;
  };
  useEffect(() => {
    if (storageBridge()) return;
    const check = (event: StorageEvent) => {
      if (event.key === null || event.key === PROJECTS_INDEX_KEY) refresh();
    };
    window.addEventListener('storage', check);
    return () => window.removeEventListener('storage', check);
  }, []);
  const retry = () => {
    if (!storageBridge()) return refresh();
    // Desktop and self-hosted sessions read the index and its revision once at startup.
    location.reload();
    return true;
  };
  return (
    <>
      {/* An open editor may still hold the only copy of an unsaved draft. */}
      {started && <div hidden={!!problem}>{children(!!problem)}</div>}
      {problem && <Recovery problem={problem} retry={retry} />}
    </>
  );
}
