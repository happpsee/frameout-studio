// How subtitles look, one style for the preview and the exported picture: white text with a dark
// outline, centred near the bottom, wrapped to fit, sized to the picture's height.

export type PlacedSubtitle = { text: string; at: number; length: number };

export const SUBTITLE_FONT = '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
/** Text height as a share of the picture's height, and the gap below it. */
export const SUBTITLE_SIZE = 0.042;
export const SUBTITLE_BOTTOM = 0.1;

/** The subtitles showing at second `time` of the film. */
export const subtitlesAt = (subtitles: PlacedSubtitle[], time: number) =>
  subtitles.filter(item => time >= item.at && time < item.at + item.length);

/** Lines of `text` no wider than `width`, breaking between characters (Chinese has no spaces). */
function wrap(context: CanvasRenderingContext2D, text: string, width: number) {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && context.measureText(line + char).width > width) {
        lines.push(line);
        line = char;
      } else line += char;
    }
    lines.push(line);
  }
  return lines;
}

/** Draws the subtitles over a frame already on the canvas. */
export function drawSubtitles(
  context: CanvasRenderingContext2D,
  subtitles: PlacedSubtitle[],
  width: number,
  height: number,
) {
  if (!subtitles.length) return;
  const size = Math.round(height * SUBTITLE_SIZE);
  context.save();
  context.filter = 'none';
  context.globalAlpha = 1;
  context.font = `500 ${size}px ${SUBTITLE_FONT}`;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  context.lineJoin = 'round';
  context.lineWidth = Math.max(2, size * 0.18);
  context.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  context.fillStyle = '#fff';
  const lines = subtitles.flatMap(item => wrap(context, item.text, width * 0.86));
  const lineHeight = size * 1.3;
  let y = height * (1 - SUBTITLE_BOTTOM) - (lines.length - 1) * lineHeight;
  for (const line of lines) {
    context.strokeText(line, width / 2, y);
    context.fillText(line, width / 2, y);
    y += lineHeight;
  }
  context.restore();
}
