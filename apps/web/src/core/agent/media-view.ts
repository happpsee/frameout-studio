import { msg } from '../../i18n';
import type { Card } from '../../types';

/** Longest side of an image an agent looks at; enough to judge it, small enough to send. */
const VIEW_EDGE = 1024;
const SHEET_FRAMES = 8;
/** A closer look: up to this many frames, on a wider sheet. */
const MAX_FRAMES = 24;
const DENSE_EDGE = 1620;

export function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export const jpeg = (canvas: HTMLCanvasElement) =>
  canvas.toDataURL('image/jpeg', 0.85).slice('data:image/jpeg;base64,'.length);

// A stalled request or a decoder failure must not hold up every video behind it.
const VIDEO_WAIT_MS = 15_000;
const unreadable = () => new Error(msg('视频无法读取', 'Could not read the video.'));

function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', start: () => void) {
  return new Promise<void>((resolve, reject) => {
    const ready = () => finish();
    const failed = () => finish(unreadable());
    function finish(error?: Error) {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
      video.removeEventListener('abort', failed);
      if (error) reject(error);
      else resolve();
    }
    const timer = setTimeout(
      () =>
        finish(
          new Error(msg('读取视频超时，请重试', 'Reading the video timed out. Please retry.')),
        ),
      VIDEO_WAIT_MS,
    );
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
    video.addEventListener('abort', failed);
    try {
      start();
    } catch {
      failed();
    }
  });
}

export async function loadVideo(src: string) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    await waitForVideo(video, 'loadeddata', () => {
      video.src = src;
    });
    if (
      !Number.isFinite(video.duration) ||
      video.duration <= 0 ||
      !video.videoWidth ||
      !video.videoHeight
    )
      throw unreadable();
    return video;
  } catch (error) {
    video.removeAttribute('src');
    video.load();
    throw error;
  }
}

export async function seek(video: HTMLVideoElement, seconds: number) {
  if (video.error || !Number.isFinite(video.duration)) throw unreadable();
  const target = Math.min(Math.max(0, seconds), Math.max(0, video.duration - 0.05));
  if (
    !video.seeking &&
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    video.currentTime === target
  )
    return;
  await waitForVideo(video, 'seeked', () => {
    video.currentTime = target;
  });
}

/** Which part of a video to look at, and how closely. */
export type ViewOptions = { from?: number; to?: number; frames?: number };

/**
 * The card as a JPEG an agent can look at: an image scaled down, or a video as a sheet of
 * frames evenly spread over the chosen span, left to right, top to bottom.
 */
export async function viewCard(card: Card, options: ViewOptions = {}) {
  if (card.missingMedia)
    throw new Error(
      msg('这张卡片的素材缺失，需要重新导入', 'This card’s media is missing. Import it again.'),
    );
  if (card.kind === 'audio') throw new Error('音频卡片没有画面，用 check_video 看它的声音');
  if (card.kind === 'image') {
    const image = new Image();
    image.src = card.src;
    await image.decode();
    const scale = Math.min(1, VIEW_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = canvasOf(image.naturalWidth * scale, image.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return {
      data: jpeg(canvas),
      note: msg(
        `图片 ${image.naturalWidth}×${image.naturalHeight}`,
        `Image ${image.naturalWidth} × ${image.naturalHeight}`,
      ),
    };
  }
  const video = await loadVideo(card.src);
  try {
    const count = Math.min(MAX_FRAMES, Math.max(1, Math.round(options.frames ?? SHEET_FRAMES)));
    const start = Math.min(Math.max(0, options.from ?? 0), video.duration);
    const end = Math.min(Math.max(start, options.to ?? video.duration), video.duration);
    const columns = count <= SHEET_FRAMES ? Math.min(4, count) : 6;
    const rows = Math.ceil(count / columns);
    const edge = count <= SHEET_FRAMES ? VIEW_EDGE : DENSE_EDGE;
    const cell = Math.min(1, edge / columns / video.videoWidth);
    const width = video.videoWidth * cell;
    const height = video.videoHeight * cell;
    const sheet = canvasOf(width * columns, height * rows);
    const context = sheet.getContext('2d')!;
    const times: number[] = [];
    for (let i = 0; i < count; i++) {
      const time = start + ((i + 0.5) / count) * (end - start);
      times.push(Math.round(time * 100) / 100);
      await seek(video, time);
      context.drawImage(
        video,
        (i % columns) * width,
        Math.floor(i / columns) * height,
        width,
        height,
      );
    }
    return {
      data: jpeg(sheet),
      note: msg(
        `视频 ${video.videoWidth}×${video.videoHeight}，${Math.round(video.duration * 100) / 100} 秒；${count} 帧依次取自 ${times.join('、')} 秒`,
        `Video ${video.videoWidth} × ${video.videoHeight}, ${Math.round(video.duration * 100) / 100} s. ${count} frames at ${times.join(', ')} s.`,
      ),
    };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

/** One frame of a video card, full size, as a PNG file named after the card and the second. */
export async function frameFile(card: Card, seconds: number) {
  if (card.kind !== 'video')
    throw new Error(msg('只能从视频卡片取帧', 'Select a video card to extract a frame.'));
  const video = await loadVideo(card.src);
  try {
    await seek(video, seconds);
    const canvas = canvasOf(video.videoWidth, video.videoHeight);
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error(msg('取帧失败', 'Could not extract the frame.'));
    const at = Math.round(Math.min(seconds, video.duration) * 100) / 100;
    return new File([blob], msg(`${card.name} · ${at}秒.png`, `${card.name} · ${at}s.png`), {
      type: 'image/png',
    });
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
