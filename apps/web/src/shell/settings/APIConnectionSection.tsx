import { msg } from '../../i18n';
import type { RefObject } from 'react';
import { PROVIDERS } from '@frameout/shared';
import type { Provider } from '../../types';
import { desktopBridge } from '../../platform';
import Select from '../../ui/Select';
import Icon from '../../ui/Icon';
import { providerLabel } from './model-options';
import { providerIds } from './preferences';
import type useAPISettings from './useAPISettings';

type ConnectionSettings = Pick<
  ReturnType<typeof useAPISettings>,
  | 'draft'
  | 'switchProvider'
  | 'patch'
  | 'remember'
  | 'keychain'
  | 'reveal'
  | 'setReveal'
  | 'setRemember'
>;

export default function APIConnectionSection({
  settings,
  keyField,
}: {
  settings: ConnectionSettings;
  keyField: RefObject<HTMLInputElement | null>;
}) {
  const { draft, switchProvider, patch, remember, keychain, reveal, setReveal, setRemember } =
    settings;
  const preset = PROVIDERS[draft.provider];
  return (
    <section className="fo-api-section">
      <strong className="fo-api-section-title">
        {msg('01 / 供应商与连接', '/ Provider and connection')}
      </strong>
      <div className="fo-api-field">
        <label>{msg('供应商', 'Provider')}</label>
        <Select
          label={msg('供应商', 'Provider')}
          value={draft.provider}
          onChange={value => switchProvider(value as Provider)}
          options={providerIds.map(id => ({ value: id, label: providerLabel(id) }))}
        />
      </div>
      <div className="fo-api-field">
        <label htmlFor="api-base">Base URL</label>
        <input
          id="api-base"
          type="url"
          required
          readOnly={draft.provider !== 'compatible'}
          value={draft.baseUrl}
          onChange={event => patch('baseUrl', event.target.value)}
          placeholder="https://api.example.com/v1"
        />
        <small>
          {draft.provider === 'compatible'
            ? msg(
                '自定义接口由浏览器直连，供应商需要允许跨域。',
                'Your browser connects to this endpoint directly. The provider must allow cross-origin requests.',
              )
            : msg(
                '通过帧外服务转发到供应商官方地址。',
                'FRAMEOUT forwards requests to the provider’s official endpoint.',
              )}
        </small>
      </div>
      <div className="fo-api-field">
        <div className="fo-api-label-row">
          <label htmlFor="api-key">API Key</label>
          <span className="fo-api-key-state">
            {draft.key
              ? remember && keychain
                ? msg('已填写 · 本机加密保存', 'Entered · Encrypted on this device')
                : msg('已填写 · 仅本页', 'Entered · This session only')
              : msg('未配置', 'Not configured')}
          </span>
        </div>
        <div className="fo-api-key-row">
          <input
            ref={keyField}
            id="api-key"
            type={reveal ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={draft.key}
            onChange={event => patch('key', event.target.value)}
            placeholder={msg('输入你的供应商密钥', 'Enter your provider’s API key')}
          />
          <button
            type="button"
            className="fo-api-reveal"
            aria-label={
              reveal ? msg('隐藏 API Key', 'Hide API key') : msg('显示 API Key', 'Show API key')
            }
            aria-pressed={reveal}
            onClick={() => setReveal(value => !value)}
          >
            {reveal ? msg('隐藏', 'Hide') : msg('显示', 'Show')}
          </button>
        </div>
        {keychain && (
          <label className="fo-api-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={event => setRemember(event.target.checked)}
            />
            {msg('在本机加密保存此 Key', 'Save this key securely on this device')}
          </label>
        )}
        {preset.keyUrl && (
          <small>
            {msg('还没有 Key？', 'Need a key? ')}
            <a
              href={preset.keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={event => {
                const desktop = desktopBridge();
                if (desktop) {
                  event.preventDefault();
                  void desktop.openProviderConsole(preset.keyUrl).catch(() => {});
                }
              }}
            >
              {msg(
                `到${providerLabel(draft.provider)}控制台创建`,
                `Create one in the ${providerLabel(draft.provider)} console`,
              )}
              <Icon name="arrow-up-right" />
            </a>
            {msg('生成费用由供应商按次收取。', ' Your provider charges for each generation.')}
          </small>
        )}
      </div>
    </section>
  );
}
