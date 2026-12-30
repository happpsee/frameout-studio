export type VideoFailure = 'decode' | 'timeout' | 'cancelled';

/** Subscribe before assigning src or currentTime. A media abort is a decoder failure. */
export function waitForVideo(
  video: HTMLVideoElement,
  target: { src: string } | { currentTime: number },
  failure: (reason: VideoFailure) => Error,
  signal?: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(failure('cancelled'));
    const event = 'src' in target ? 'loadeddata' : 'seeked';
    const ready = () => finish();
    const failed = () => finish('decode');
    const cancelled = () => finish('cancelled');
    const timer = setTimeout(() => finish('timeout'), 15_000);
    function finish(reason?: VideoFailure) {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
      video.removeEventListener('abort', failed);
      signal?.removeEventListener('abort', cancelled);
      if (reason) reject(failure(reason));
      else resolve();
    }
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
    video.addEventListener('abort', failed);
    signal?.addEventListener('abort', cancelled);
    try {
      if ('src' in target) video.src = target.src;
      else video.currentTime = target.currentTime;
    } catch {
      failed();
    }
  });
}
