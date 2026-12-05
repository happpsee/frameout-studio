import { msg } from '../../i18n';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { closeOnBackdropClick } from '../../ui/dialog';
import Icon from '../../ui/Icon';
import './archive-dialog.css';

export default function ArchiveDialog({
  title,
  busy,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="fo-archive-dialog"
      aria-labelledby={heading}
      onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={closeOnBackdropClick(() => !busy && onClose())}
    >
      <header>
        <h2 id={heading}>{title}</h2>
        <button
          type="button"
          className="fo-icon-button"
          disabled={busy}
          onClick={onClose}
          aria-label={msg('关闭', 'Close')}
        >
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
