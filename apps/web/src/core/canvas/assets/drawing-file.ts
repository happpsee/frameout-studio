import type { Card } from '../../../types';
import { checksum } from '../../project/checksum';
import { cardBlob } from './shelf';
import { png } from './sheet';

export type Point = { x: number; y: number };
export type Mark = {
  kind: 'pen' | 'box' | 'text';
  points: Point[];
  color: string;
  size: number;
  text?: string;
};
export type Drawing = {
  width: number;
  height: number;
  base: Blob | null;
  image: HTMLImageElement | null;
  marks: Mark[];
};
export const blankDrawing = (): Drawing => ({
  width: 1280,
  height: 720,
  base: null,
  image: null,
  marks: [],
});
const kind = new TextEncoder().encode('foDR');
const word = (n: number) => {
  const result = new Uint8Array(4);
  new DataView(result.buffer).setUint32(0, n);
  return result;
};
const readWord = (bytes: Uint8Array, offset: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);

// Standard PNG render for generation, with one private ancillary chunk after IHDR for reopening.
export async function drawingFile(
  render: Blob,
  drawing: Drawing,
  marks: Mark[],
  name: string,
): Promise<File> {
  const metadata = new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      width: drawing.width,
      height: drawing.height,
      marks,
      mime: drawing.base?.type,
    }),
  );
  const payload = new Blob([
    word(metadata.length),
    metadata,
    ...(drawing.base ? [drawing.base] : []),
  ]);
  const crc = await checksum(new Blob([kind, payload]));
  return new File(
    [render.slice(0, 33), word(payload.size), kind, payload, word(crc), render.slice(33)],
    name + '.png',
    { type: 'image/png' },
  );
}
function validMark(m: Mark) {
  return (
    m &&
    ['pen', 'box', 'text'].includes(m.kind) &&
    /^#[a-f\d]{6}$/i.test(m.color) &&
    Number.isFinite(m.size) &&
    m.size > 0 &&
    m.size <= 1 &&
    (m.text === undefined || typeof m.text === 'string') &&
    Array.isArray(m.points) &&
    m.points.length &&
    m.points.every(p => p && [p.x, p.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1))
  );
}
export async function readDrawing(blob: Blob) {
  if (blob.type !== 'image/png' || blob.size < 45) return null;
  const header = new Uint8Array(await blob.slice(0, 45).arrayBuffer());
  if (readWord(header, 0) !== 0x89504e47 || !kind.every((v, i) => header[37 + i] === v))
    return null;
  const size = readWord(header, 33);
  const jsonSize = readWord(header, 41);
  const end = 41 + size;
  if (size < 4 || end + 4 > blob.size || jsonSize > size - 4) throw new Error('绘图底稿不完整。');
  const savedCrc = new Uint8Array(await blob.slice(end, end + 4).arrayBuffer());
  if ((await checksum(blob.slice(37, end))) !== readWord(savedCrc, 0))
    throw new Error('绘图数据校验失败。');
  const doc = JSON.parse(await blob.slice(45, 45 + jsonSize).text());
  if (
    doc.version !== 1 ||
    ![doc.width, doc.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) ||
    doc.width * doc.height > 16777216 ||
    !Array.isArray(doc.marks) ||
    !doc.marks.every(validMark)
  )
    throw new Error('绘图底稿无法读取。');
  const base = 45 + jsonSize < end ? blob.slice(45 + jsonSize, end, doc.mime) : null;
  return {
    width: doc.width as number,
    height: doc.height as number,
    marks: doc.marks as Mark[],
    base,
  };
}
async function decode(blob: Blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function openDrawing(card?: Card): Promise<Drawing> {
  if (!card) return blankDrawing();
  const blob = await cardBlob(card);
  const saved = await readDrawing(blob);
  if (saved) return { ...saved, image: saved.base ? await decode(saved.base) : null };
  const image = await decode(blob);
  const scale = Math.min(
    1,
    8192 / Math.max(image.naturalWidth, image.naturalHeight),
    Math.sqrt(16777216 / (image.naturalWidth * image.naturalHeight)),
  );
  const width = Math.max(1, Math.floor(image.naturalWidth * scale));
  const height = Math.max(1, Math.floor(image.naturalHeight * scale));
  // Embed a raster background for SVGs; the saved PNG is self-contained on another device.
  let base = blob;
  if (scale < 1 || blob.type.startsWith('image/svg')) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('设备无法创建画布。');
    ctx.drawImage(image, 0, 0, width, height);
    base = await png(canvas);
  }
  return { width, height, image, base, marks: [] };
}
export function paint(ctx: CanvasRenderingContext2D, doc: Drawing, marks: Mark[]) {
  const { width: w, height: h } = doc;
  ctx.clearRect(0, 0, w, h);
  if (doc.image) ctx.drawImage(doc.image, 0, 0, w, h);
  else {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  for (const mark of marks) {
    const [p] = mark.points;
    const q = mark.points.at(-1)!;
    ctx.strokeStyle = ctx.fillStyle = mark.color;
    ctx.lineWidth = mark.size * Math.min(w, h);
    ctx.lineJoin = ctx.lineCap = 'round';
    if (mark.kind === 'box') ctx.strokeRect(p.x * w, p.y * h, (q.x - p.x) * w, (q.y - p.y) * h);
    else if (mark.kind === 'text') {
      ctx.font = Math.max(10, ctx.lineWidth * 5) + 'px sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(mark.text ?? '', p.x * w, p.y * h);
    } else if (mark.points.length === 1) {
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, ctx.lineWidth / 2, 0, 2 * Math.PI);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(p.x * w, p.y * h);
      for (const dot of mark.points.slice(1)) ctx.lineTo(dot.x * w, dot.y * h);
      ctx.stroke();
    }
  }
}
