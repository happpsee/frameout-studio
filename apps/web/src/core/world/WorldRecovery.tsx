import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { isDesktop, storageBridge } from '../../platform';
import Icon from '../../ui/Icon';
import { downloadFile } from '../../ui/download-file';
import { originalWorldFile } from '../project/desktop-storage';
import '../project/index-guard.css';
import { loadLibrary, retryWorldFile, WORLDS_KEY } from './world-library';

function instructions() {
  if (isDesktop())
    return msg(
      '请先下载原文件，再从备份恢复应用数据目录中的世界观文件。恢复后点重试。',
      'Download the original file first. Restore the world library in the app data folder from a backup, then retry.',
    );
  if (storageBridge())
    return msg(
      '请先下载原文件，联系管理员从备份恢复服务器上的世界观文件。恢复后点重试。',
      'Download the original file first. Ask your administrator to restore the world library on the server, then retry.',
    );
  return msg(
    '请下载原文件并保留网站数据。从备份恢复浏览器中的世界观后点重试。',
    'Download the original file and keep your site data. Restore the browser’s world library from a backup, then retry.',
  );
}

export default function WorldRecovery({ damaged }: { damaged: boolean }) {
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!damaged && !failed) void loadLibrary().catch(() => setFailed(true));
  }, [damaged, failed]);
  function download() {
    try {
      const file = originalWorldFile();
      if (file === null) throw new Error();
      downloadFile(new Blob([file], { type: 'application/octet-stream' }), WORLDS_KEY + '.json');
      setStatus(msg('已请求下载世界观原文件。', 'Requested a download of the original file.'));
    } catch {
      setStatus(msg('下载失败，请检查下载权限。', 'Download failed. Check download permissions.'));
    }
  }
  if (!damaged && !failed)
    return (
      <main className="fo-index-recovery" aria-busy="true">
        <span role="status">{msg('正在加载世界观…', 'Loading worlds…')}</span>
      </main>
    );
  return (
    <main className="fo-index-recovery">
      <section aria-labelledby="world-recovery-title">
        <div className="fo-index-brand">FRAMEOUT</div>
        <h1 id="world-recovery-title">
          {damaged
            ? msg('世界观文件损坏', 'World library damaged')
            : msg('世界观读取失败', 'Could not load worlds')}
        </h1>
        <p role="alert">
          {damaged
            ? instructions()
            : msg(
                '暂时无法读取世界观。请检查存储或网络连接后重试。',
                'Could not read your world library. Check your storage or connection, then retry.',
              )}
        </p>
        {damaged && (
          <div className="fo-index-file">
            <Icon name="folder" />
            <div>
              <strong>
                {WORLDS_KEY}
                {isDesktop() ? '.data' : ''}
              </strong>
              <small>
                {msg(
                  '原文件已保留。下载只包含世界观数据，不含图片。',
                  'The original is intact. The download includes world data without image files.',
                )}
              </small>
            </div>
          </div>
        )}
        <div className="fo-index-actions">
          {damaged && (
            <button type="button" className="fo-text-button" onClick={download}>
              <Icon name="download" />
              {msg('下载原文件', 'Download original file')}
            </button>
          )}
          <button
            type="button"
            className="fo-primary-button"
            onClick={() => {
              setStatus('');
              setFailed(false);
              if (damaged) retryWorldFile();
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
