import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import { PROVIDERS } from '@frameout/shared';
import { hasModelList, parameterOptions, providerLabel } from '../../shell/settings/model-options';
import Icon from '../../ui/Icon';
import ModelField from '../../shell/settings/ModelField';
import { sourced } from '../../shell/settings/account';
import Select from '../../ui/Select';

export default function DesktopGenerationSettings({
  config,
  video,
  disabled,
  onChange,
  onSettings,
}: {
  config: AIConfig;
  video: boolean;
  disabled: boolean;
  onChange: (config: AIConfig) => void;
  onSettings: () => void;
}) {
  // Videos may run elsewhere (万相, the 帧外账号); their choices come from there.
  const shown = video ? sourced(config, 'video') : config;
  const elsewhere = shown.provider !== config.provider;
  const preset = PROVIDERS[shown.provider];
  const { sizes, durations, ratios, resolutions } = parameterOptions(shown);
  const patch = <K extends keyof AIConfig>(key: K, value: AIConfig[K]) =>
    onChange({ ...config, [key]: value });
  const model = {
    id: 'fo-quick-model',
    label: msg('生成模型', 'Generation model'),
    provider: shown.provider,
    kind: video ? ('video' as const) : ('image' as const),
    value: video ? shown.videoModel : config.imageModel,
    onChange: (value: string) => patch(video ? 'videoModel' : 'imageModel', value),
    // Where videos run elsewhere, that source sets the model.
    disabled: disabled || (video && (!preset.canVideo || elsewhere)),
  };
  return (
    <>
      <button
        type="button"
        className="fo-service-connection"
        aria-label={msg('API 设置', 'API settings')}
        onClick={onSettings}
      >
        <span>
          <i className={config.key ? 'is-connected' : undefined} />
          {providerLabel(config.provider)}
        </span>
        <span>
          {config.key ? msg('已配置', 'Configured') : msg('连接服务', 'Connect provider')}
          <Icon name="settings" />
        </span>
      </button>
      <fieldset className="fo-generation-parameters" disabled={disabled}>
        <legend>{msg('生成参数', 'Generation settings')}</legend>
        {hasModelList(shown.provider) ? (
          <label>
            {msg('模型', 'Model')}
            <ModelField {...model} />
          </label>
        ) : (
          <>
            <label htmlFor="fo-quick-model">{msg('模型', 'Model')}</label>
            <ModelField {...model} />
          </>
        )}
        {video ? (
          <>
            <label>
              {msg('时长', 'Duration')}
              <Select
                label={msg('生成视频时长', 'Video duration')}
                value={String(config.duration)}
                options={durations}
                onChange={value => patch('duration', Number(value))}
                disabled={disabled || !preset.canVideo}
              />
            </label>
            <div className="fo-parameter-row">
              <label>
                {msg('画幅', 'Aspect ratio')}
                <Select
                  label={msg('生成视频画幅', 'Video aspect ratio')}
                  value={config.videoRatio}
                  options={ratios}
                  onChange={value => patch('videoRatio', value)}
                  disabled={disabled || !preset.canVideo}
                />
              </label>
              <label>
                {msg('分辨率', 'Resolution')}
                <Select
                  label={msg('生成视频分辨率', 'Video resolution')}
                  value={config.resolution}
                  options={resolutions}
                  onChange={value => patch('resolution', value)}
                  disabled={disabled || !preset.canVideo}
                />
              </label>
            </div>
            {!preset.canVideo && (
              <p className="fo-work-note">
                {msg(
                  '当前服务仅支持图片。请在 API 设置中连接视频服务。',
                  'This service only supports images. Connect a video provider in API settings.',
                )}
              </p>
            )}
          </>
        ) : (
          <label>
            {msg('图片尺寸', 'Image size')}
            <Select
              label={msg('生成图片尺寸', 'Image size')}
              value={config.imageSize}
              options={sizes}
              onChange={value => patch('imageSize', value)}
              disabled={disabled}
            />
          </label>
        )}
      </fieldset>
    </>
  );
}
