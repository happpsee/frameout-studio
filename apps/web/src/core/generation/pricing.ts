import { accountPriceFen, imagePrice, PROVIDERS, videoPrice } from '@frameout/shared';

export { imagePrice, videoPrice };
import type { AIConfig, Card, ProjectState } from '../../types';
import { accountSnapshot, sourced, usesAccount } from '../../shell/settings/account';

// The label says how many references were sent, the world's cast pictures included; reference
// lines can be removed later, so they only count when the label says nothing.
const referencesIn = (card: Card) =>
  Math.max(card.referenceIds?.length ?? 0, Number(/参考 (\d+)/.exec(card.label ?? '')?.[1] ?? 0));

/**
 * What the next generation with these settings would cost, before it is started. `fromText`: a
 * video with no first frame, which 万相 makes with its dearer text-to-video model.
 */
export function quote(
  settings: AIConfig,
  kind: 'image' | 'video',
  references = 0,
  fromText = false,
) {
  // Priced where it will run: the user's key, the 帧外账号, or 万相.
  return configuredQuote(sourced(settings, kind), kind, references, fromText);
}

// The Wan adapter selects the text model whenever no first frame is sent.
export const requestedVideoModel = (config: Omit<AIConfig, 'key'>, fromText: boolean) =>
  fromText && config.provider === 'dashscope' ? 'wan2.6-t2v' : config.videoModel;

export function configuredQuote(
  config: Omit<AIConfig, 'key'>,
  kind: 'image' | 'video',
  references: number,
  fromText: boolean,
) {
  const preset = PROVIDERS[config.provider];
  const listed =
    kind === 'image'
      ? imagePrice({
          provider: config.provider,
          model: config.imageModel,
          size: config.imageSize,
          references,
        })
      : videoPrice({
          provider: config.provider,
          model: requestedVideoModel(config, fromText),
          resolution: config.resolution,
          seconds: Number(config.duration || preset?.videoDurations[0] || 5),
        });
  if (listed === null || !usesAccount(kind)) return listed;
  const markup = accountSnapshot().view?.modelMarkup;
  if (markup === undefined) return null;
  // Each paid submission is rounded before a batch or comparison adds its prices.
  const fen = accountPriceFen(listed, markup);
  return fen === null ? null : fen / 100;
}

/**
 * About what a generated card cost, in yuan, or null when it was not generated here, failed,
 * is still running, or was made with a model whose price is not listed.
 */
export function estimateCost(card: Card): number | null {
  const provider = card.provider;
  if (
    !provider ||
    !['ark', 'dashscope', 'kling', 'minimax', 'vidu'].includes(provider) ||
    card.missingMedia
  )
    return null;
  if (card.kind === 'video') {
    if (card.job?.status !== 'succeeded' || !card.duration) return null;
    return videoPrice({
      provider,
      model: card.job.config.videoModel || card.model,
      resolution: card.job.config.resolution,
      seconds: card.duration,
    });
  }
  if (card.job || !card.generatedAt || provider !== 'ark') return null;
  return imagePrice({
    provider: 'ark',
    model: card.model,
    size: card.size,
    references: referencesIn(card),
  });
}

const round = (yuan: number) => Math.round(yuan * 100) / 100;

/** About what the generated cards on the canvas cost, in yuan; unpriced cards count as 0. */
export function projectCost(cards: Card[]) {
  let total = 0;
  for (const card of cards) total += estimateCost(card) ?? 0;
  return round(total);
}

/** Everything spent on the project: the cards on the canvas and the generated cards deleted since. */
export const totalCost = (project: Pick<ProjectState, 'cards' | 'discardedCost'>) =>
  round(projectCost(project.cards) + (project.discardedCost ?? 0));

export const formatYuan = (yuan: number) => `¥${yuan.toFixed(2)}`;
