import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import { PROVIDERS } from '@frameout/shared';
import { hasModelList, parameterOptions } from './model-options';
import { isDesktop } from '../../platform';
import ModelField from './ModelField';
import Select from '../../ui/Select';

/** API settings, section 02: model choice. Desktop also keeps the picture parameters here. */
export default function APIModelSection({
  draft,
  patch,
}: {
  draft: AIConfig;
  patch: <K extends keyof AIConfig>(name: K, value: AIConfig[K]) => void;
}) {
  const preset = PROVIDERS[draft.provider];
  // The web composer has its own pickers; desktop also shows them in the right-hand panel.
  const parameters = isDesktop() ? parameterOptions(draft) : null;
  // A dropdown names itself; only the compatible text field needs the label tied to it.
  const labelFor = (id: string) => (hasModelList(draft.provider) ? undefined : id);
  return (
    <section className="fo-api-section">
      <strong className="fo-api-section-title">
        {parameters
          ? msg('02 / 模型与画面参数', '/ Models and output settings')
          : msg('02 / 模型', '/ Models')}
      </strong>
      <div className="fo-api-grid">
        <div className="fo-api-field">
          <label htmlFor={labelFor('image-model')}>{msg('图片模型', 'Image model')}</label>
          <ModelField
            id="image-model"
            label={msg('图片模型', 'Image model')}
            provider={draft.provider}
            kind="image"
            value={draft.imageModel}
            onChange={value => patch('imageModel', value)}
          />
        </div>
        {parameters && (
          <div className="fo-api-field">
            <label>{msg('图片尺寸', 'Image size')}</label>
            <Select
              label={msg('图片尺寸', 'Image size')}
              value={draft.imageSize}
              onChange={value => patch('imageSize', value)}
              options={parameters.sizes}
            />
          </div>
        )}
        {preset.canVideo && (
          <div className="fo-api-field">
            <label htmlFor={labelFor('video-model')}>{msg('视频模型', 'Video model')}</label>
            <ModelField
              id="video-model"
              label={msg('视频模型', 'Video model')}
              provider={draft.provider}
              kind="video"
              value={draft.videoModel}
              onChange={value => patch('videoModel', value)}
            />
          </div>
        )}
        {preset.canVideo && parameters && (
          <>
            <div className="fo-api-field">
              <label>{msg('视频时长', 'Video duration')}</label>
              <Select
                label={msg('视频时长', 'Video duration')}
                value={String(draft.duration)}
                onChange={value => patch('duration', Number(value))}
                options={parameters.durations}
              />
            </div>
            <div className="fo-api-field">
              <label>{msg('视频比例', 'Video aspect ratio')}</label>
              <Select
                label={msg('视频比例', 'Video aspect ratio')}
                value={draft.videoRatio}
                onChange={value => patch('videoRatio', value)}
                options={parameters.ratios}
              />
            </div>
            <div className="fo-api-field">
              <label>{msg('视频分辨率', 'Video resolution')}</label>
              <Select
                label={msg('视频分辨率', 'Video resolution')}
                value={draft.resolution}
                onChange={value => patch('resolution', value)}
                options={parameters.resolutions}
              />
            </div>
          </>
        )}
      </div>
      <p className="fo-api-capability-note">
        {draft.provider === 'openai'
          ? msg(
              '此配置用于图片生成。生成视频请使用火山方舟或支持视频协议的兼容服务。',
              'This setup generates images. For video, choose Volcengine Ark or a compatible video service.',
            )
          : msg(
              preset.note,
              draft.provider === 'imagineart'
                ? 'ImagineArt bills your key for each generation. Select 2.0 to edit with up to three reference images.'
                : draft.provider === 'ark'
                  ? 'Enable your chosen models in the Ark console. Image-to-video keeps the aspect ratio of the first frame.'
                  : 'The browser connects directly. Your service must allow cross-origin requests and support the selected image or video API. Use the model name from your provider.',
            )}
        {!parameters &&
          msg(
            ' 尺寸、时长、比例在输入框旁边调整。',
            ' Adjust dimensions, duration and aspect ratio next to the prompt.',
          )}
      </p>
    </section>
  );
}
