import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import { PROVIDERS } from '@frameout/shared';
import { parameterOptions, providerLabel } from '../../shell/settings/model-options';
import { sourced } from '../../shell/settings/account';
import Select from '../../ui/Select';
import '../../styles/composer-parameters.css';

/** Web composer: the picture settings for the current mode, right next to the prompt. */
export default function ComposerParameters({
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
  const { sizes, durations, ratios, resolutions } = parameterOptions(shown);
  const patch = <K extends keyof AIConfig>(key: K, value: AIConfig[K]) =>
    onChange({ ...config, [key]: value });
  if (video && !PROVIDERS[shown.provider].canVideo)
    return (
      <button
        type="button"
        className="fo-composer-param-note"
        onClick={onSettings}
        disabled={disabled}
      >
        {providerLabel(config.provider)}{' '}
        {msg('不能生成视频，去换服务', 'does not support video. Switch providers')}
      </button>
    );
  const field = (
    label: string,
    value: string,
    options: { value: string; label: string }[],
    change: (value: string) => void,
  ) => (
    <Select
      className="fo-composer-param"
      label={label}
      value={value}
      options={options}
      onChange={change}
      disabled={disabled}
    />
  );
  return (
    <div
      className="fo-composer-params"
      role="group"
      aria-label={msg('画面参数', 'Generation settings')}
    >
      {video ? (
        <>
          {field(msg('视频时长', 'Video duration'), String(config.duration), durations, value =>
            patch('duration', Number(value)),
          )}
          {field(msg('视频比例', 'Video aspect ratio'), config.videoRatio, ratios, value =>
            patch('videoRatio', value),
          )}
          {field(msg('视频分辨率', 'Video resolution'), config.resolution, resolutions, value =>
            patch('resolution', value),
          )}
        </>
      ) : (
        field(msg('图片尺寸', 'Image size'), config.imageSize, sizes, value =>
          patch('imageSize', value),
        )
      )}
    </div>
  );
}
