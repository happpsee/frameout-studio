import { msg } from '../../i18n';
// Choices shown in the model dropdowns and the generation parameter pickers.
// Model IDs here must match ones the adapters in packages/shared/src/ai-client.ts already handle.
import {
  currentCatalog,
  customVideo,
  FLUX_IMAGE,
  IMAGINEART_IMAGE,
  PROVIDERS,
} from '@frameout/shared';
import type { AIConfig, Provider } from '../../types';

export type ModelKind = 'image' | 'video';
type Option = { value: string; label: string };
const PROVIDER_NAMES = {
  openai: 'OpenAI',
  ark: 'Volcengine Ark',
  compatible: 'OpenAI-compatible service',
  dashscope: 'Alibaba Cloud Model Studio',
  deepseek: 'DeepSeek',
  fal: 'fal · FLUX',
  imagineart: 'ImagineArt',
  kling: 'Kling',
  minimax: 'MiniMax Hailuo',
  vidu: 'Vidu',
  manifest: 'Custom video service',
};
/** `baseUrl` names which of the operator's video services, whose own label is shown. */
export function providerLabel(provider: Provider, baseUrl = '') {
  const custom = provider === 'manifest' && customVideo(currentCatalog(), baseUrl);
  if (custom) return custom.label;
  return msg(PROVIDERS[provider].label, PROVIDER_NAMES[provider]);
}

type KnownModel = { id: string; name: string; note: string };

const knownModels = (): Readonly<Record<Provider, Record<ModelKind, readonly KnownModel[]>>> => ({
  openai: {
    image: [
      {
        id: 'gpt-image-1.5',
        name: 'GPT Image 1.5',
        note: msg(
          '推荐，用参考图时更能保住人物长相',
          'Recommended for keeping faces consistent with reference images',
        ),
      },
      { id: 'gpt-image-2', name: 'GPT Image 2', note: msg('新一代图片模型', 'Newer image model') },
    ],
    video: [],
  },
  ark: {
    image: [
      {
        id: 'doubao-seedream-5-0-pro-260628',
        name: 'Seedream 5.0 Pro',
        note: msg(
          '推荐，画质好，可用参考图',
          'Recommended for high-quality images and reference support',
        ),
      },
    ],
    video: [
      {
        id: 'doubao-seedance-2-5-260628',
        name: 'Seedance 2.5',
        note: msg(
          '推荐，可从文字或首帧图生成视频',
          'Recommended for text-to-video and first-frame video generation',
        ),
      },
    ],
  },
  // The compatible endpoint takes any model name the service provides; it keeps a text field.
  compatible: { image: [], video: [] },
  dashscope: {
    image: [],
    video: [
      {
        id: 'wan2.6-i2v-flash',
        name: '万相 2.6 Flash',
        note: msg('便宜，从首帧图生成带声音的视频', 'Cheap, with sound, from a first frame'),
      },
    ],
  },
  deepseek: { image: [], video: [] },
  fal: {
    image: [{ id: FLUX_IMAGE.model, name: 'FLUX.1 Schnell', note: msg('文生图', 'Text to image') }],
    video: [],
  },
  imagineart: {
    image: Object.entries(IMAGINEART_IMAGE.models).map(([id, name]) => ({
      id,
      name,
      note:
        id === IMAGINEART_IMAGE.defaultModel
          ? msg('文生图或最多 3 张参考图', 'Text or up to 3 references')
          : msg('文生图', 'Text to image'),
    })),
    video: [],
  },
  // The operator's video service names its own model in its manifest.
  manifest: { image: [], video: [] },
  kling: {
    image: [],
    video: [
      {
        id: 'kling-2.6',
        name: '可灵 2.6',
        note: msg('便宜，可从文字或首帧生成', 'Cheap, from words or a first frame'),
      },
    ],
  },
  minimax: {
    image: [],
    video: [
      {
        id: 'MiniMax-H3-Highspeed',
        name: '海螺 H3 极速版',
        note: msg('有声，可从文字或首帧生成', 'With sound, from words or a first frame'),
      },
    ],
  },
  vidu: {
    image: [],
    video: [
      {
        id: 'viduq3-turbo',
        name: 'Vidu Q3 Turbo',
        note: msg('较快，可从文字或首帧生成', 'Fast, from words or a first frame'),
      },
    ],
  },
});

/** Whether the provider's models are picked from a list rather than typed in. */
export const hasModelList = (provider: Provider) => provider !== 'compatible';

/** Dropdown options for a provider's models; a saved model not in the list stays selectable. */
export function modelOptions(provider: Provider, kind: ModelKind, current: string): Option[] {
  const options = knownModels()[provider][kind].map(model => ({
    value: model.id,
    label: `${model.name} · ${model.note}`,
  }));
  if (current && !options.some(option => option.value === current))
    options.push({ value: current, label: msg(`当前：${current}`, `Current: ${current}`) });
  return options;
}

const withCurrent = (values: readonly string[], current: string) =>
  current && !values.includes(current) ? [current, ...values] : [...values];

function sizeLabel(value: string) {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) return value;
  const [width, height] = [Number(match[1]), Number(match[2])];
  const shape =
    width > height
      ? msg('横图', 'Landscape')
      : width < height
        ? msg('竖图', 'Portrait')
        : msg('方图', 'Square');
  return `${width}×${height} ${shape}`;
}

const ratioLabels = (): Record<string, string> => ({
  '16:9': msg('16:9 横屏', '16:9 Landscape'),
  '9:16': msg('9:16 竖屏', '9:16 Portrait'),
  '1:1': msg('1:1 方形', '1:1 Square'),
});

/** Picker options for image size, video duration, ratio and resolution. */
export function parameterOptions(config: AIConfig) {
  const preset = PROVIDERS[config.provider];
  const custom = config.provider === 'manifest' && customVideo(currentCatalog(), config.baseUrl);
  // The compatible video adapter only maps 16:9 / 9:16 at 720p or 1080p.
  const compatible = config.provider === 'compatible';
  const ratios = compatible ? ['16:9', '9:16'] : ['16:9', '9:16', '1:1'];
  // 万相, 可灵 and Vidu make 720P or 1080P; 海螺's fast model 480P or 768P.
  const resolutions =
    config.provider === 'minimax'
      ? ['480p', '768p']
      : compatible || ['dashscope', 'kling', 'vidu'].includes(config.provider)
        ? ['720p', '1080p']
        : ['480p', '720p', '1080p'];
  const durations = preset.videoDurations.length ? preset.videoDurations : ['5'];
  return {
    sizes: withCurrent(preset.imageSizes, config.imageSize).map(value => ({
      value,
      label: sizeLabel(value),
    })),
    durations: (custom && custom.durations
      ? custom.durations.map(String)
      : withCurrent(durations, String(config.duration))
    ).map(value => ({
      value,
      label: msg(`${value} 秒`, `${value} s`),
    })),
    ratios: withCurrent(ratios, config.videoRatio).map(value => ({
      value,
      label: ratioLabels()[value] || value,
    })),
    resolutions: (custom && custom.resolutions
      ? custom.resolutions
      : withCurrent(resolutions, config.resolution)
    ).map(value => ({
      value,
      label: value,
    })),
  };
}
