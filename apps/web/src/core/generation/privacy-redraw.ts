// A video refused because its first frame shows a real face. Ark takes faces its own image model
// drew on the same account within 30 days, so a photo, an old picture or one from another
// service is redrawn by it, the same person and framing, and that picture makes the video.
import { PRIVACY_MESSAGE } from '@frameout/shared';
import { msg } from '../../i18n';
import type { AIConfig, Card, GenerationMode } from '../../types';
import { sourced } from '../../shell/settings/account';
import { quote } from './pricing';

const TRUSTED_DAYS = 30;
const DAY = 86_400_000;

export const REDRAW_PROMPT =
  '照着图1重新画一张写实照片：人物的长相、发型、服装、姿势、构图、背景和光线都保持一致，不要加文字。';

/** Why the first frame was refused, in words the user can act on; null when it is not that. */
export function refusedFrame(video: Card, cards: Card[], now = Date.now()) {
  // A video task that never made a video is still an image card holding its job.
  if (!video.sourceId || !video.job?.error?.includes(PRIVACY_MESSAGE)) return null;
  const frame = cards.find(card => card.id === video.sourceId && card.kind === 'image');
  if (!frame || frame.missingMedia) return null;
  const made = frame.generatedAt ? Date.parse(frame.generatedAt) : NaN;
  const why =
    !frame.provider || Number.isNaN(made)
      ? msg('首帧是上传的照片', 'The first frame is an uploaded photo')
      : frame.provider !== 'ark'
        ? msg('首帧不是用火山方舟画的', 'The first frame was not drawn with Ark')
        : now - made > TRUSTED_DAYS * DAY
          ? msg('首帧是 30 天前画的', 'The first frame was drawn over 30 days ago')
          : msg('首帧可能被改过', 'The first frame may have been edited');
  return {
    frame,
    reason: msg(
      `${why}，方舟不收这样的真人脸。让方舟照着它重画一张，30 天内就能直接出视频。`,
      `${why}; Ark refuses real faces like this. Have Ark redraw it, then make the video from the new one.`,
    ),
  };
}

/** The 照着重画 action for a refused video, or undefined when it does not apply. */
export function redrawOf(
  video: Card,
  cards: Card[],
  generation: {
    config: AIConfig;
    generate: (
      source?: Card,
      request?: { prompt: string; mode: GenerationMode; near: Card; references: Card[] },
    ) => Promise<void>;
  },
) {
  const refused = refusedFrame(video, cards);
  if (!refused || sourced(generation.config, 'image').provider !== 'ark') return undefined;
  const { frame } = refused;
  return {
    reason: refused.reason,
    price: quote(generation.config, 'image', 1),
    run: () =>
      void generation.generate(undefined, {
        prompt: REDRAW_PROMPT,
        mode: 'image',
        near: frame,
        references: [frame],
      }),
  };
}
