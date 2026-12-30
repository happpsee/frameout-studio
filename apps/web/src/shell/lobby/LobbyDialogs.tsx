import { displayProjectTitle } from '../../core/project/project';
import { msg } from '../../i18n';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { closeOnBackdropClick } from '../../ui/dialog';
import type { ProjectSummary } from '../../core/project/projects';
import Icon from '../../ui/Icon';
import { TRASH_DAYS, daysLeft, timeAgo } from './format';

interface LobbyDialogProps {
  title: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

/** A modal that is open while mounted. Esc and a backdrop click close it. */
export function LobbyDialog({ title, onClose, className, children }: LobbyDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    // showModal puts focus on the first button (the close ×); a dialog that asks for text
    // should start in its text field instead.
    element.querySelector('input')?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`fo-lobby-dialog${className ? ' ' + className : ''}`}
      aria-labelledby={headingId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={closeOnBackdropClick(onClose)}
    >
      <div className="fo-lobby-dialog-head">
        <h2 id={headingId}>{title}</h2>
        <button
          type="button"
          className="fo-lobby-icon-button"
          aria-label={msg('关闭', 'Close')}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function useListEdit() {
  const [failed, setFailed] = useState<string>();
  function apply(edit: () => void, id = '') {
    try {
      edit();
      setFailed(undefined);
      return true;
    } catch {
      setFailed(id);
      return false;
    }
  }
  const error = failed !== undefined && (
    <p className="fo-save-conflict" role="alert">
      {msg(
        '项目列表保存失败。请检查浏览器的存储权限和剩余空间后重试。',
        'Could not save the project list. Check browser storage permissions and free space, then try again.',
      )}
    </p>
  );
  return { apply, error, failed };
}

interface RenameDialogProps {
  project: ProjectSummary;
  onRename: (title: string) => void;
  onClose: () => void;
}

export function RenameDialog({ project, onRename, onClose }: RenameDialogProps) {
  const { apply, error } = useListEdit();
  const [title, setTitle] = useState(project.title);
  const trimmed = title.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed) return;
    if (trimmed === project.title || apply(() => onRename(trimmed))) onClose();
  };
  return (
    <LobbyDialog title={msg('重命名项目', 'Rename project')} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="fo-lobby-field">
          <span>{msg('项目名称', 'Project name')}</span>
          <input
            value={title}
            maxLength={80}
            onFocus={event => event.currentTarget.select()}
            onChange={event => setTitle(event.target.value)}
          />
        </label>
        {error}
        <div className="fo-lobby-dialog-actions">
          <button type="button" className="fo-lobby-secondary" onClick={onClose}>
            {msg('取消', 'Cancel')}
          </button>
          <button type="submit" className="fo-primary-button" disabled={!trimmed}>
            {msg('保存', 'Save')}
          </button>
        </div>
      </form>
    </LobbyDialog>
  );
}

interface DeleteDialogProps {
  project: ProjectSummary;
  onDelete: () => void;
  onClose: () => void;
}

export function DeleteDialog({ project, onDelete, onClose }: DeleteDialogProps) {
  const { apply, error } = useListEdit();
  return (
    <LobbyDialog
      title={msg(
        `删除「${displayProjectTitle(project.title)}」？`,
        `Delete “${displayProjectTitle(project.title)}”?`,
      )}
      onClose={onClose}
    >
      <p className="fo-lobby-dialog-text">
        {msg(
          `会移入已删除项目，保留 ${TRASH_DAYS} 天，可以恢复。`,
          `You can restore this project for ${TRASH_DAYS} days after deleting it.`,
        )}
      </p>
      {error}
      <div className="fo-lobby-dialog-actions">
        <button type="button" className="fo-lobby-secondary" autoFocus onClick={onClose}>
          {msg('取消', 'Cancel')}
        </button>
        <button
          type="button"
          className="fo-lobby-danger"
          onClick={() => {
            if (apply(onDelete)) onClose();
          }}
        >
          {msg('删除', 'Delete')}
        </button>
      </div>
    </LobbyDialog>
  );
}

interface TrashDialogProps {
  projects: readonly ProjectSummary[];
  now: number;
  onRestore: (id: string) => void;
  onClose: () => void;
}

export function TrashDialog({ projects, now, onRestore, onClose }: TrashDialogProps) {
  const { apply, error, failed } = useListEdit();
  return (
    <LobbyDialog
      title={msg('已删除项目', 'Deleted projects')}
      className="fo-lobby-trash"
      onClose={onClose}
    >
      <p className="fo-lobby-dialog-text">
        {msg(
          `删除的项目保留 ${TRASH_DAYS} 天，之后自动清除。`,
          `Deleted projects are kept for ${TRASH_DAYS} days before they are removed permanently.`,
        )}
      </p>
      {projects.length ? (
        <ul className="fo-lobby-trash-list">
          {projects.map(project => (
            <li key={project.id}>
              <div>
                <strong>{displayProjectTitle(project.title)}</strong>
                <span>
                  {project.deletedAt !== undefined
                    ? msg(
                        `${timeAgo(project.deletedAt, now)}删除 · `,
                        `Deleted ${timeAgo(project.deletedAt, now)} · `,
                      )
                    : ''}
                  {timeRemaining(project.deletedAt ?? now, now)}
                </span>
                {failed === project.id && error}
              </div>
              <button
                type="button"
                className="fo-lobby-secondary"
                aria-label={msg(
                  `恢复「${displayProjectTitle(project.title)}」`,
                  `Restore “${displayProjectTitle(project.title)}”`,
                )}
                onClick={() => apply(() => onRestore(project.id), project.id)}
              >
                {msg('恢复', 'Restore')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="fo-lobby-trash-empty">{msg('没有已删除的项目。', 'No deleted projects.')}</p>
      )}
    </LobbyDialog>
  );
}

function timeRemaining(deletedAt: number, now: number) {
  const days = daysLeft(deletedAt, now);
  return days ? msg(`还剩 ${days} 天`, `${days} days remaining`) : msg('待清理', 'Pending cleanup');
}
