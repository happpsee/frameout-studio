import type { PlacedSubtitle } from './subtitle-style';

function stamp(ms: number) {
  const pad = (value: number, width = 2) => String(Math.floor(value)).padStart(width, '0');
  return (
    pad(ms / 3600000) +
    ':' +
    pad((ms / 60000) % 60) +
    ':' +
    pad((ms / 1000) % 60) +
    ',' +
    pad(ms % 1000, 3)
  );
}

export function toSrt(cues: PlacedSubtitle[], duration = Infinity) {
  const blocks = [];
  for (const cue of [...cues].sort((a, b) => a.at - b.at)) {
    const start = Math.round(Math.max(0, cue.at) * 1000);
    const end = Math.round(Math.min(duration, cue.at + cue.length) * 1000);
    if (end > start && cue.text.trim())
      blocks.push(
        [
          blocks.length + 1,
          stamp(start) + ' --> ' + stamp(end),
          cue.text.trim().replace(/\r\n?|\n/g, '\r\n'),
        ].join('\r\n'),
      );
  }
  return blocks.join('\r\n\r\n') + (blocks.length ? '\r\n' : '');
}

function seconds(time: string) {
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(time);
  return match
    ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
    : NaN;
}

export function fromSrt(text: string): PlacedSubtitle[] {
  const blocks = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/);
  return blocks.map((block, index) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const range = /^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(lines.shift()?.trim() ?? '');
    const at = seconds(range?.[1] ?? '');
    const until = seconds(range?.[2] ?? '');
    const words = lines.join('\n').trim();
    if (!(until > at) || !words) throw new Error(`第 ${index + 1} 段 SRT 缺少有效时间码或字幕文字`);
    return { text: words, at, length: until - at };
  });
}
