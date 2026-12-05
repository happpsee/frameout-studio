// The range picked when cutting a piece out of a video, kept sensible, ported from BeefTV
// (reference/BeefTV/web/src/lib/canvas/canvas-video-inline-trim.ts) in seconds.

export type TrimRange = { start: number; end: number };

/** The shortest piece that can be cut. */
export const MIN_TRIM = 0.1;

/** The range inside the video, start before end, at least the shortest piece long. */
export function normalizeTrim(range: TrimRange, duration: number): TrimRange {
  const length = Math.max(MIN_TRIM, duration);
  let start = Math.min(length, Math.max(0, range.start));
  let end = Math.min(length, Math.max(0, range.end));
  if (end < start) [start, end] = [end, start];
  if (end - start >= MIN_TRIM) return { start, end };
  if (start + MIN_TRIM <= length) return { start, end: start + MIN_TRIM };
  return { start: length - MIN_TRIM, end: length };
}

/** The range moved by `delta` seconds, keeping its length and staying inside the video. */
export function moveTrim(range: TrimRange, delta: number, duration: number): TrimRange {
  const { start, end } = normalizeTrim(range, duration);
  const length = end - start;
  const next = Math.min(Math.max(0, start + delta), duration - length);
  return { start: next, end: next + length };
}
