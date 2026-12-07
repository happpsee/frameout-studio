// Prices of what FRAMEOUT generates, shared by the page (estimates shown before paying) and the
// server (what a 帧外账号 call is charged).
import { PROVIDERS } from './ai-client.ts';

// Prices in yuan, from Volcano Ark's billing page (docs.volcengine.com/docs/82379/1544106),
// updated there on 2026-11-17. Only what this app generates with by default is listed; any
// other model shows no price rather than a guess. Update this table when Ark changes prices.

/** Per output image by pixel count, and per reference image after the first (which is free). */
const IMAGE: Record<string, { small: number; large: number; input: number }> = {
  'doubao-seedream-5-0-pro': { small: 0.3, large: 0.6, input: 0.02 },
};
/** Above this many pixels an image costs the larger price. */
const LARGE_PIXELS = 2.61e6;
/** Pixels of the sizes this app asks for; 2K and 4K are past the line at any aspect ratio. */
const SIZE_PIXELS: Record<string, number> = {
  '1K': 1024 * 1024,
  '2K': 2048 * 2048,
  '4K': 4096 * 4096,
};

/** Per second of a 16:9 video whose input has no video in it, by output resolution. */
const VIDEO: Record<string, Record<string, number>> = {
  'doubao-seedance-2-5': { '480p': 0.67, '720p': 1.51, '1080p': 3.74, '4k': 6.03 },
  'doubao-seedance-2-5-flash': { '480p': 0.44, '720p': 0.99 },
  // 阿里云百炼 万相 (help.aliyun.com/zh/model-studio/model-pricing, 2026-11-30), with sound.
  'wan2.6-i2v-flash': { '720p': 0.3, '1080p': 0.5 },
  'wan2.6-i2v': { '720p': 0.6, '1080p': 1 },
  'wan2.6-t2v': { '720p': 0.6, '1080p': 1 },
  // 可灵 (klingai.com/document-api/pricing/base/video, 2026-12-07): 2.6 without sound.
  'kling-2.6': { '720p': 0.3, '1080p': 0.5 },
  // MiniMax 海螺 (platform.minimaxi.com/docs/guides/pricing-paygo, 2026-12-07), with sound.
  'MiniMax-H3-Highspeed': { '480p': 0.26, '768p': 0.4 },
  // Vidu (platform.vidu.cn/docs/overview/pricing, 2026-12-07): 12 and 13 credits a second, 32 to ¥1.
  'viduq3-turbo': { '720p': 0.375, '1080p': 0.40625 },
};

/** Providers whose videos have listed prices. */
const VIDEO_PROVIDERS = ['ark', 'dashscope', 'kling', 'minimax', 'vidu'] as const;
const isVideoProvider = (provider: string): provider is (typeof VIDEO_PROVIDERS)[number] =>
  (VIDEO_PROVIDERS as readonly string[]).includes(provider);

/** Model ids carry a date suffix (…-260628); prices are listed by the name before it. */
const family = (model: string) => model.replace(/-\d{6}$/, '');

const round = (yuan: number) => Math.round(yuan * 100) / 100;

/** About what one image would cost, or null when its model has no listed price. */
export function imagePrice(o: {
  provider: string;
  model?: string;
  size?: string;
  references: number;
}) {
  if (o.provider !== 'ark') return null;
  const price = IMAGE[family(o.model || PROVIDERS.ark.defaultImageModel)];
  if (!price) return null;
  const pixels = SIZE_PIXELS[o.size ?? '2K'] ?? SIZE_PIXELS['2K'];
  const output = pixels > LARGE_PIXELS ? price.large : price.small;
  return round(output + Math.max(0, o.references - 1) * price.input);
}

/** About what one video would cost, or null when its model or resolution has no listed price. */
export function videoPrice(o: {
  provider: string;
  model?: string;
  resolution?: string;
  seconds: number;
}) {
  if (!isVideoProvider(o.provider) || !o.seconds) return null;
  const rates = VIDEO[family(o.model || PROVIDERS[o.provider].defaultVideoModel)];
  const perSecond = rates?.[String(o.resolution ?? '720p').toLowerCase()];
  return perSecond ? round(perSecond * Math.round(o.seconds)) : null;
}
