// Where and how a shot's picture is drawn in the exported frame, as the preview shows it.

export type ExportSize = { width: number; height: number };

export const TONES: Record<string, string> = {
  cool: 'saturate(.65) hue-rotate(17deg) brightness(.91)',
  warm: 'saturate(.85) sepia(.18) brightness(1.1)',
};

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

export function frameOffsets(count: number, fps: number) {
  return Array.from({ length: count }, (_, i) => i / fps);
}

/** Frame start times (seconds, within the shot) for a shot of the given length. */
export function shotFrameTimes(duration: number, fps: number): number[] {
  return frameOffsets(Math.max(1, Math.round(duration * fps)), fps);
}

/** Parses a CSS object-position such as "50% 20%" or "left top" into fractions. */
export function objectPosition(value = ''): { x: number; y: number } {
  const keywords: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  const parts = value.trim().split(/\s+/).filter(Boolean);
  const parse = (part: string | undefined) => {
    if (!part) return 0.5;
    if (part in keywords) return keywords[part];
    const percent = /^(-?\d+(?:\.\d+)?)%$/.exec(part);
    if (percent) return Number(percent[1]) / 100;
    return part === '0' ? 0 : 0.5;
  };
  // A single vertical keyword ("top") applies to y; anything else reads x first.
  if (parts.length === 1 && (parts[0] === 'top' || parts[0] === 'bottom'))
    return { x: 0.5, y: parse(parts[0]) };
  return { x: parse(parts[0]), y: parse(parts[1]) };
}

/** Destination rectangle for CSS object-fit contain/cover with an object-position. */
export function fitRect(
  source: ExportSize,
  target: ExportSize,
  fit: 'contain' | 'cover',
  position = { x: 0.5, y: 0.5 },
) {
  const scale =
    fit === 'contain'
      ? Math.min(target.width / source.width, target.height / source.height)
      : Math.max(target.width / source.width, target.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  return {
    x: (target.width - width) * position.x,
    y: (target.height - height) * position.y,
    width,
    height,
  };
}
