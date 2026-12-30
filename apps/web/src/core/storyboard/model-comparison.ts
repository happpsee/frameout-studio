import { PROVIDERS } from '@frameout/shared';
import { configuredQuote } from '../generation/pricing';
import { msg } from '../../i18n';
import type { AIConfig, Card } from '../../types';
import {
  ACCOUNT_VIDEO_SERVICES,
  type AccountVideoService,
  klingKeyValue,
  minimaxKeyValue,
  sourced,
  usesAccount,
  viduKeyValue,
  wanKeyValue,
} from '../../shell/settings/account';
import { startingProfile } from '../../shell/settings/preferences';
import { CARD_HEIGHT } from '../canvas/canvas-camera';
import { STEP_X } from '../canvas/canvas-layout';
import { DRAFT_LABEL } from '../canvas/card-links';
import { shotDescription, shotText } from './shot-directions';

export interface ComparisonVideo {
  source: Card;
  name: string;
  prompt: string;
  config: AIConfig;
  at: { x: number; y: number };
}

const modelNames = (): Record<AccountVideoService, string> => ({
  ark: 'Seedance 2.5',
  dashscope: msg('万相 2.6 Flash', 'Wan 2.6 Flash'),
  kling: msg('可灵 2.6', 'Kling 2.6'),
  minimax: msg('海螺 H3', 'Hailuo H3'),
  vidu: 'Vidu Q3 Turbo',
});

/** Cost and submission use the same official model, duration, resolution and payment source.
 * The explicit choices never change preferences or borrow another provider's key. */
export function comparisonModels(config: AIConfig, frames: Card[]) {
  const account = usesAccount('video');
  const payment = account ? sourced(config, 'video') : undefined;
  const keys = {
    ark: config.provider === 'ark' ? config.key : startingProfile('ark').key,
    dashscope: wanKeyValue(),
    kling: klingKeyValue(),
    minimax: minimaxKeyValue(),
    vidu: viduKeyValue(),
  };
  return ACCOUNT_VIDEO_SERVICES.map(provider => {
    const preset = PROVIDERS[provider];
    const durations = preset.videoDurations.map(Number);
    const resolution =
      provider === 'minimax'
        ? config.resolution === '480p'
          ? '480p'
          : '768p'
        : config.resolution === '1080p'
          ? '1080p'
          : '720p';
    const key = payment?.key ?? keys[provider];
    const variants = frames.map(source => {
      const seconds = source.storyboard?.seconds ?? config.duration;
      const duration = durations.reduce((a, b) =>
        Math.abs(a - seconds) <= Math.abs(b - seconds) ? a : b,
      );
      const settings: AIConfig = {
        ...config,
        provider,
        key,
        quotedMarkup: payment?.quotedMarkup,
        baseUrl: preset.baseUrl,
        videoModel: preset.defaultVideoModel,
        transport: 'proxy',
        duration,
        resolution,
      };
      const price = configuredQuote(settings, 'video', 0, false);
      return { config: settings, price };
    });
    const price = variants.some(item => item.price === null)
      ? null
      : variants.reduce((sum, item) => sum + item.price!, 0);
    return {
      provider,
      name: modelNames()[provider],
      resolution,
      variants,
      price,
      ready: Boolean(key),
    };
  });
}

export type ComparisonModel = ReturnType<typeof comparisonModels>[number];
export const eligibleFrame = (card: Card) =>
  card.kind === 'image' &&
  card.label !== DRAFT_LABEL &&
  !card.missingMedia &&
  !card.job &&
  Boolean(card.src) &&
  Boolean(card.storyboard || card.prompt?.trim());

/** One row per shot, one column per model. The positions are fixed before any request starts. */
export function comparisonRows(frames: Card[], models: ComparisonModel[], cards: Card[]) {
  if (
    !frames.length ||
    !frames.every(eligibleFrame) ||
    models.length < 2 ||
    models.length > 3 ||
    new Set(models.map(item => item.provider)).size !== models.length ||
    models.some(
      model => !model.ready || model.price === null || model.variants.length !== frames.length,
    )
  ) {
    throw new Error(
      msg('请选择 2 到 3 个已配置的模型。', 'Choose two or three configured models.'),
    );
  }
  const x = Math.min(...frames.map(card => card.x));
  const y = Math.max(...cards.map(card => card.y)) + CARD_HEIGHT + 40;
  return frames.map((source, row): ComparisonVideo[] => {
    const shot = source.storyboard;
    const description = shotDescription(source.prompt ?? '', shot);
    const prompt = shotText(description, shot, 'video');
    if (!prompt)
      throw new Error(msg('请先填写镜头提示词。', 'Enter a prompt for each shot first.'));
    return models.map((model, column) => ({
      source,
      prompt,
      config: model.variants[row].config,
      name: `${source.name} · ${model.name}`,
      at: { x: x + column * STEP_X, y: y + row * (CARD_HEIGHT + 40) },
    }));
  });
}
