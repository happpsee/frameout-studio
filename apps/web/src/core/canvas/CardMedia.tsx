import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Card } from '../../types';
import { getLocale } from '../../i18n';
import { MISSING_MEDIA, PENDING_MEDIA, placeholder } from '../project/project';
import { DRAFT_LABEL } from './card-links';
import { thumbnails } from './thumbnails';
import ShotDraft from '../storyboard/ShotDraft';

// Projects keep stable placeholder URLs. Localize their display without rewriting stored media.
const englishPlaceholders = new Map([
  [MISSING_MEDIA, placeholder('Media unavailable')],
  [PENDING_MEDIA, placeholder('Video generation task')],
  [placeholder(DRAFT_LABEL), placeholder('Awaiting generation')],
  [placeholder('图片生成失败'), placeholder('Image generation failed')],
  [placeholder('图片生成中'), placeholder('Generating image')],
]);

export function CardMedia({
  card,
  original = false,
  onDuration,
}: {
  card: Card;
  /** Show the stored file even when a thumbnail exists: the card is drawn large. */
  original?: boolean;
  onDuration?: (duration: number) => void;
}) {
  const thumbnail = useSyncExternalStore(thumbnails.subscribe, () => thumbnails.peek(card));
  useEffect(() => thumbnails.request(card), [card]);
  // A video shown by its first frame has no element to report its length; the thumbnail does.
  const posterDuration = card.kind === 'image' ? undefined : thumbnail?.duration;
  const report = useRef(onDuration);
  report.current = onDuration;
  useEffect(() => {
    if (posterDuration) report.current?.(posterDuration);
  }, [posterDuration]);
  const style = {
    objectPosition: card.crop ?? '50% 50%',
    objectFit: card.provider ? ('contain' as const) : ('cover' as const),
  };
  // A shot the AI broke a script into says what it will show until it is generated.
  if (card.label === DRAFT_LABEL && card.storyboard && card.prompt)
    return <ShotDraft card={card} />;
  const placeholderUrl = englishPlaceholders.get(card.src);
  if (placeholderUrl)
    return (
      <img
        src={getLocale() === 'en' ? placeholderUrl : card.src}
        alt={card.name}
        draggable={false}
        style={style}
      />
    );
  const poster = card.poster ?? thumbnail?.src;
  const stillOnly = !original && Boolean(thumbnail);
  // A sound is only ever shown as its waveform; until that is drawn the box stays empty.
  if (card.kind === 'audio')
    return thumbnail ? <img src={thumbnail.src} alt={card.name} draggable={false} /> : null;
  return card.kind === 'video' && !card.missingMedia && !stillOnly ? (
    <video
      src={card.src}
      poster={poster}
      muted
      playsInline
      preload="metadata"
      draggable={false}
      style={style}
      onLoadedMetadata={event => {
        const duration = event.currentTarget.duration;
        if (Number.isFinite(duration) && duration > 0) onDuration?.(duration);
      }}
    />
  ) : (
    <img
      src={stillOnly ? thumbnail!.src : card.src}
      alt={card.name}
      draggable={false}
      style={style}
    />
  );
}
