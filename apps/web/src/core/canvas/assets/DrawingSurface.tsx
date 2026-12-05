import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import type { Drawing, Mark, Point } from './drawing-file';
import { paint } from './drawing-file';
import type { Rect } from './sheet';

export type Tool = Mark['kind'] | 'crop' | 'grid';
export function cropBox(a: Point, b: Point, doc: Drawing): Rect {
  const x = Math.min(doc.width - 1, Math.floor(Math.min(a.x, b.x) * doc.width));
  const y = Math.min(doc.height - 1, Math.floor(Math.min(a.y, b.y) * doc.height));
  return {
    x,
    y,
    w: Math.max(1, Math.ceil(Math.max(a.x, b.x) * doc.width) - x),
    h: Math.max(1, Math.ceil(Math.max(a.y, b.y) * doc.height) - y),
  };
}
type Props = {
  canvas: RefObject<HTMLCanvasElement | null>;
  doc: Drawing;
  marks: Mark[];
  tool: Tool;
  color: string;
  size: number;
  text: string;
  rows: number;
  cols: number;
  crop: Rect | null;
  add: (mark: Mark) => void;
  onCrop: (rect: Rect) => void;
};
export default function DrawingSurface({
  canvas,
  doc,
  marks,
  tool,
  color,
  size,
  text,
  rows,
  cols,
  crop,
  add,
  onCrop,
}: Props) {
  const gesture = useRef<{ id: number; mark: Mark } | null>(null);
  function render(mark?: Mark) {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paint(ctx, doc, mark ? [...marks, mark] : marks);
  }
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paint(ctx, doc, marks);
  }, [canvas, doc, marks, tool]);
  const point = (ev: PointerEvent<HTMLCanvasElement>): Point => {
    const box = ev.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height)),
    };
  };
  function start(ev: PointerEvent<HTMLCanvasElement>) {
    if (tool === 'grid' || ev.button !== 0 || gesture.current || !ev.isPrimary) return;
    if (tool === 'text' && !text.trim()) return;
    const mark: Mark = { kind: tool === 'crop' ? 'box' : tool, points: [point(ev)], size, color };
    if (tool === 'text') {
      add({ ...mark, text: text.trim() });
      return;
    }
    ev.currentTarget.setPointerCapture(ev.pointerId);
    gesture.current = { mark, id: ev.pointerId };
    if (tool !== 'crop') render(mark);
  }
  function move(ev: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current;
    if (!g || g.id !== ev.pointerId) return;
    const p = point(ev);
    if (tool === 'crop') onCrop(cropBox(g.mark.points[0], p, doc));
    else {
      if (tool === 'box') g.mark.points[1] = p;
      else g.mark.points.push(p);
      render(g.mark);
    }
  }
  function finish(ev: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current;
    if (!g || g.id !== ev.pointerId) return;
    move(ev);
    gesture.current = null;
    if (tool !== 'crop') add(g.mark);
  }
  return (
    <div className="fo-art-surface">
      <canvas
        ref={canvas}
        width={doc.width}
        height={doc.height}
        aria-label="绘图画布"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => {
          gesture.current = null;
          render();
        }}
      />
      {tool === 'grid' && (
        <i
          className="fo-art-grid"
          style={{ backgroundSize: 100 / cols + '% ' + 100 / rows + '%' }}
        />
      )}
      {tool === 'crop' && crop && (
        <i
          className="fo-art-crop"
          style={{
            left: (crop.x / doc.width) * 100 + '%',
            top: (crop.y / doc.height) * 100 + '%',
            width: (crop.w / doc.width) * 100 + '%',
            height: (crop.h / doc.height) * 100 + '%',
          }}
        />
      )}
    </div>
  );
}
