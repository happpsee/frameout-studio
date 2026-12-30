/** Quantize each cut against the same timeline clock so fractional shot lengths do not accumulate rounding errors. */
export function cutFrames(shots: readonly { duration: number }[], fps: number) {
  let seconds = 0;
  let end = 0;
  return shots.map(shot => {
    const start = end;
    seconds += shot.duration;
    end = Math.max(start + 1, Math.round(seconds * fps));
    return { start, end };
  });
}
