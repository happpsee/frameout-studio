// Snapping on the film timeline, ported from BeefTV
// (reference/BeefTV/web/src/lib/timeline/timeline-snap.ts), in seconds instead of milliseconds:
// a dragged time snaps to the playhead or to a cut between shots or clips when it comes close.

/** How close, in pixels, a dragged edge has to come to snap. */
export const SNAP_PIXELS = 8;

/**
 * The time to use for `time`: the nearest of `targets` within `pixels` on screen, or `time`
 * itself when none is that close or snapping is off.
 */
export function snapTime(
  time: number,
  targets: number[],
  {
    pixelsPerSecond,
    enabled,
    pixels = SNAP_PIXELS,
  }: {
    pixelsPerSecond: number;
    enabled: boolean;
    pixels?: number;
  },
) {
  if (!enabled) return time;
  const reach = pixels / Math.max(pixelsPerSecond, 1e-6);
  let best = time;
  let distance = Infinity;
  for (const target of targets) {
    const gap = Math.abs(target - time);
    if (gap <= reach && gap < distance) {
      best = target;
      distance = gap;
    }
  }
  return best;
}
