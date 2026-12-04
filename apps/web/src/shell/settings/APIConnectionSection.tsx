import type { RefObject } from 'react';
import { PROVIDERS } from '@frameout/shared';
import type { Provider } from '../../types';
import { desktopBridge } from '../../platform';
import Select from '../../ui/Select';
import Icon from '../../ui/Icon';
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
      <strong className="fo-api-section-title">01 / 供应商与连接</strong>
      <div className="fo-api-field">
        <label>供应商</label>
        <Select
          label="供应商"
          value={draft.provider}
          onChange={value => switchProvider(value as Provider)}
          options={providerIds.map(id => ({ value: id, label: PROVIDERS[id].label }))}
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
            ? '自定义接口由浏览器直连，供应商需要允许跨域。'
            : '通过帧外服务转发到供应商官方地址。'}
        </small>
      </div>
      <div className="fo-api-field">
        <div className="fo-api-label-row">
          <label htmlFor="api-key">API Key</label>
          <span className="fo-api-key-state">
            {draft.key
              ? remember && keychain
                ? '已填写 · 本机钥匙串'
                : '已填写 · 仅本页'
              : '未配置'}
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
            placeholder="输入你的供应商密钥"
          />
          <button
            type="button"
            className="fo-api-reveal"
            aria-label={reveal ? '隐藏 API Key' : '显示 API Key'}
            aria-pressed={reveal}
            onClick={() => setReveal(value => !value)}
          >
            {reveal ? '隐藏' : '显示'}
          </button>
        </div>
        {keychain && (
          <label className="fo-api-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={event => setRemember(event.target.checked)}
            />
            在本机钥匙串中记住此 Key
          </label>
        )}
        {preset.keyUrl && (
          <small>
            还没有 Key？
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
              到{preset.label}控制台创建
              <Icon name="arrow-up-right" />
            </a>
            生成费用由供应商按次收取。
          </small>
        )}
      </div>
    </section>
  );
}
