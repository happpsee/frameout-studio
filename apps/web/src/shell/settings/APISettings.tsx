import { useEffect, useRef } from 'react';
import Icon from '../../ui/Icon';
import ModelSection from './APIModelSection';
import APIConnectionSection from './APIConnectionSection';
import useAPISettings, { type APISettingsProps } from './useAPISettings';
import { closeOnBackdropClick } from '../../ui/dialog';

/** notice explains why the dialog opened (for example, a generation without a key). */
export default function APISettings(props: APISettingsProps) {
  const { open, onClose, config, notice = '' } = props;
  const settings = useAPISettings(props);
  const { draft, patch, keychain, test, testing, status, clearKeys, save, saving } = settings;
  const dialog = useRef<HTMLDialogElement>(null);
  const keyField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal();
      // When sent here to add a key, start in the key field rather than on the close button.
      if (notice && !config.key) keyField.current?.focus();
    }
    if (!open) dialog.current?.close();
  }, [open, config, notice]);

  return (
    <dialog
      ref={dialog}
      className="fo-api-dialog"
      aria-labelledby="fo-api-heading"
      onCancel={onClose}
      onClose={onClose}
      onClick={closeOnBackdropClick(onClose)}
    >
      <form className="fo-api-form" onSubmit={event => void save(event)}>
        <header className="fo-api-head">
          <div>
            <span className="fo-eyebrow">模型由你挑选</span>
            <h2 id="fo-api-heading">连接你的生成服务</h2>
            <p>
              {keychain
                ? '勾选下方选项可在本机加密保存密钥。取消勾选后，密钥仅在本次运行中使用。'
                : '密钥仅保留在本页内存，刷新后需要重新填写。'}
            </p>
            {notice && (
              <p className="fo-api-notice" role="status">
                {notice}
              </p>
            )}
          </div>
          <button
            type="button"
            className="fo-icon-button fo-api-close"
            aria-label="关闭 API 设置"
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </header>
        <div className="fo-api-body">
          <APIConnectionSection settings={settings} keyField={keyField} />
          <ModelSection draft={draft} patch={patch} />
          <div className="fo-api-connection">
            <button
              type="button"
              className="fo-api-test"
              disabled={testing || !draft.key}
              onClick={() => void test()}
            >
              {testing ? '正在连接…' : '测试连接'}
            </button>
            <span>只检查连接与鉴权，不发起生成。</span>
          </div>
          <p className="fo-api-status" role="status" data-state={status.kind}>
            {status.text}
          </p>
        </div>
        <footer className="fo-api-footer">
          <button type="button" className="fo-api-clear" onClick={clearKeys}>
            {keychain ? '清除所有密钥' : '清除本页所有密钥'}
          </button>
          <button type="submit" className="fo-primary-button" disabled={saving}>
            保存配置 <span>↗</span>
          </button>
        </footer>
      </form>
    </dialog>
  );
}
