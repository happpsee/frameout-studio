import type { Card } from '../../../types';
import { cardBlob } from './shelf';

export async function upscaleInput(card: Card): Promise<ArrayBuffer> {
  const source = await cardBlob(card);
  if (card.kind === 'video' || source.type === 'image/png') return source.arrayBuffer();
  const bitmap = await createImageBitmap(source);
  try {
    if (bitmap.width * bitmap.height > 16_777_216)
      throw new Error('单张输入图最多 1677 万像素，请先切分较大的图像。');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('原图解码失败。');
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('原图无法转换为 PNG。'))), 'image/png'),
    );
    return png.arrayBuffer();
  } finally {
    bitmap.close();
  }
}
