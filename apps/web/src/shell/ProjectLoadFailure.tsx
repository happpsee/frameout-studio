import { useEffect, useId, useRef } from 'react';
import { displayProjectTitle } from '../core/project/project';
import { ProjectReadError } from '../core/project/read-project';
import { msg } from '../i18n';
import { isDesktop, storageBridge } from '../platform';
import { closeOnBackdropClick } from '../ui/dialog';

export type LoadFailure = { id: string; title: string; error: unknown };

function cause(error: unknown) {
  if (error instanceof ProjectReadError) {
    if (error.reason === 'missing') return msg('找不到项目文件。', 'The project file is missing.');
    if (error.reason === 'versions')
      return msg('版本记录格式无法识别。', 'The version history is unreadable.');
    return msg('项目文件不完整或格式无法识别。', 'The project file is incomplete or unreadable.');
  }
  if (isDesktop())
    return msg('请检查应用数据目录的读取权限。', 'Check that the app can read its data folder.');
  return storageBridge()
    ? msg(
        '暂时无法从服务器读取，请检查网络后重试。',
        'Could not reach the server. Check your connection and retry.',
      )
    : msg('请检查浏览器的存储权限。', 'Check your browser’s storage permissions.');
}

export default function ProjectLoadFailure({
  failure,
  onRetry,
  onClose,
}: {
  failure: LoadFailure;
  onRetry: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const title = useId();
  const details = useId();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    retry.current?.focus();
  }, []);
  return (
    <div className="fo-studio">
      <dialog
        ref={dialog}
        className="fo-project-load"
        aria-labelledby={title}
        aria-describedby={details}
        onClick={closeOnBackdropClick(onClose)}
        onCancel={onClose}
      >
        <h2 role="status" id={title}>
          {msg('项目读取失败', 'Could not open project')}
        </h2>
        <p id={details}>
          <strong>{displayProjectTitle(failure.title)}</strong>
          {cause(failure.error)}
          {msg('', ' ')}
          {failure.error instanceof ProjectReadError
            ? msg(
                '原数据未被覆盖。如果有工程备份，可回到项目列表导入为新项目。',
                'No data was overwritten. If you have a backup, import it as a new project from the project list.',
              )
            : msg('没有覆盖原数据。', 'No project data was overwritten.')}
        </p>
        <div>
          <button type="button" className="fo-text-button" onClick={onClose}>
            {msg('返回项目列表', 'Back to projects')}
          </button>
          <button type="button" className="fo-primary-button" onClick={onRetry} ref={retry}>
            {msg('重试', 'Retry')}
          </button>
        </div>
      </dialog>
    </div>
  );
}
