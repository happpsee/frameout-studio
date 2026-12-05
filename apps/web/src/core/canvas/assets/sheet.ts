export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export function gridCells(w: number, h: number, rows: number, cols: number): Rect[] {
  if (
    ![w, h, rows, cols].every(n => Number.isSafeInteger(n) && n > 0) ||
    rows > h ||
    cols > w ||
    rows > 8 ||
    cols > 8
  )
    throw new Error('图片太小或分格数量无效。');
  return Array.from({ length: rows * cols }, (_, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const x = Math.floor((c * w) / cols);
    const y = Math.floor((r * h) / rows);
    return {
      x,
      y,
      w: Math.floor(((c + 1) * w) / cols) - x,
      h: Math.floor(((r + 1) * h) / rows) - y,
    };
  });
}
export const png = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((ok, fail) =>
    canvas.toBlob(blob => (blob ? ok(blob) : fail(new Error('图片输出失败。'))), 'image/png'),
  );
export async function cutSheet(source: HTMLCanvasElement, rectangles: Rect[], name: string) {
  const files: File[] = [];
  for (const [i, rect] of rectangles.entries()) {
    const tile = document.createElement('canvas');
    tile.width = rect.w;
    tile.height = rect.h;
    const ctx = tile.getContext('2d');
    if (!ctx) throw new Error('设备无法创建画布。');
    ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    files.push(
      new File([await png(tile)], name + ' · ' + String(i + 1).padStart(2, '0') + '.png', {
        type: 'image/png',
      }),
    );
    tile.width = 0;
    tile.height = 0;
  }
  return files;
}
