import { displayProviderError } from '../../core/generation/provider-error-text';
import { msg } from '../../i18n';
import { useEffect, useRef } from 'react';
import Icon from '../../ui/Icon';
import ModelSection from './APIModelSection';
import APIConnectionSection from './APIConnectionSection';
import AccountSection from './AccountSection';
import { VoiceSection } from '../../core/voice/VoiceParts';
import useAPISettings, { type APISettingsProps } from './useAPISettings';
import { closeOnBackdropClick } from '../../ui/dialog';

/** notice explains why the dialog opened (for example, a generation without a key). */
export default function APISettings(props: APISettingsProps) {
  const { open, onClose, config, notice = '' } = props;
  const settings = useAPISettings(props);
  const { draft, patch, keychain, test, testing, status, clearKeys, save, saving } = settings;
  const billedTest =
    draft.provider === 'fal' ? 'fal' : draft.provider === 'imagineart' ? 'ImagineArt' : '';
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
            <span className="fo-eyebrow">{msg('模型由你挑选', 'Model settings')}</span>
            <h2 id="fo-api-heading">{msg('连接你的生成服务', 'Connect your provider')}</h2>
            <p>
              {keychain
                ? msg(
                    '勾选下方选项可在本机加密保存密钥。取消勾选后，密钥仅在本次运行中使用。',
                    'Select the checkbox to store your key securely on this device. Leave it unchecked to use the key for this session only.',
                  )
                : msg(
                    '密钥仅保留在本页内存，刷新后需要重新填写。',
                    'The key stays in memory for this session. Enter it again after reloading.',
                  )}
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
            aria-label={msg('关闭 API 设置', 'Close API settings')}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </header>
        <div className="fo-api-body">
          <AccountSection />
          <APIConnectionSection settings={settings} keyField={keyField} />
          <ModelSection draft={draft} patch={patch} />
          {/* Read afresh each time the dialog opens: the key may have been added elsewhere. */}
          <VoiceSection key={String(open)} />
          <div className="fo-api-connection">
            <button
              type="button"
              className="fo-api-test"
              disabled={testing || !draft.key || Boolean(billedTest)}
              onClick={() => void test()}
            >
              {testing ? msg('正在连接…', 'Connecting…') : msg('测试连接', 'Test connection')}
            </button>
            <span>
              {billedTest
                ? msg(
                    `${billedTest} 需要通过生成一张图片验证 Key，费用以 ${billedTest} 账单为准。`,
                    `Generate an image to verify your ${billedTest} key. ${billedTest} bills for the request.`,
                  )
                : msg(
                    '只检查连接与鉴权，不发起生成。',
                    'Checks the connection and credentials without generating media.',
                  )}
            </span>
          </div>
          <p className="fo-api-status" role="status" data-state={status.kind}>
            {status.kind === 'error' ? displayProviderError(status.text) : status.text}
          </p>
        </div>
        <footer className="fo-api-footer">
          <button type="button" className="fo-api-clear" onClick={clearKeys}>
            {keychain
              ? msg('清除所有密钥', 'Clear all keys')
              : msg('清除本页所有密钥', 'Clear all keys for this session')}
          </button>
          <button type="submit" className="fo-primary-button" disabled={saving}>
            {msg('保存配置', 'Save settings')} <span>↗</span>
          </button>
        </footer>
      </form>
    </dialog>
  );
}
