import { msg } from '../../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { Card, Shot } from '../../../types';
import Icon from '../../../ui/Icon';
import { closeOnBackdropClick } from '../../../ui/dialog';
import DrawingSurface from './DrawingSurface';
import DrawingControls, { initialOptions } from './DrawingControls';
import { type Drawing, type Mark, drawingFile, openDrawing, paint } from './drawing-file';
import { cutSheet, gridCells, png, type Rect } from './sheet';

type Submit = (files: File[], cols: number, shotIds: string[]) => Promise<void>;
type Props = { card?: Card; sequence: Shot[]; onClose: () => void; onSubmit: Submit };
const drawingError = (e: unknown) => (e instanceof Error ? e.message : '图片处理失败，请重试。');
export default function DrawingEditor({ card, sequence, onClose, onSubmit }: Props) {
  const [doc, setDoc] = useState<Drawing>();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [options, setOptions] = useState(initialOptions);
  const { tool, color, size, words, rows, cols, target } = options;
  const [crop, setCrop] = useState<Rect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let live = true;
    openDrawing(card).then(
      value => {
        if (live) {
          setDoc(value);
          setMarks(value.marks);
        }
      },
      e => {
        if (live) setError(drawingError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [card]);
  const close = () => {
    if (!busy && (!doc || marks === doc.marks || window.confirm('放弃尚未保存的笔画？'))) onClose();
  };
  async function save() {
    if (!doc || !canvas.current || busy) return;
    setError('');
    setBusy(true);
    try {
      const surface = canvas.current;
      const ctx = surface.getContext('2d');
      if (!ctx) throw new Error('设备无法创建画布。');
      paint(ctx, doc, marks);
      const name = card?.name ?? '手绘构图';
      if (tool === 'grid') {
        const cells = gridCells(doc.width, doc.height, rows, cols);
        const start = sequence.findIndex(shot => shot.id === target);
        const ids = target ? sequence.slice(start, start + cells.length).map(shot => shot.id) : [];
        if (target && (start < 0 || ids.length !== cells.length))
          throw new Error('所选起点之后的镜头不足，请重新选择。');
        await onSubmit(await cutSheet(surface, cells, name), cols, ids);
      } else if (tool === 'crop') {
        if (!crop) throw new Error('请在图上拖出裁切区域。');
        await onSubmit(await cutSheet(surface, [crop], name + ' · 裁切'), 1, []);
      } else {
        const stem = doc.base || card ? name + ' · 编辑' : name;
        await onSubmit([await drawingFile(await png(surface), doc, marks, stem)], 1, []);
      }
      onClose();
    } catch (e) {
      setError(drawingError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="fo-art-dialog"
      aria-label={card ? '编辑参考图' : msg('手绘构图', 'Sketch a composition')}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
      onClick={closeOnBackdropClick(close)}
    >
      <header>
        <h2>{card ? card.name : msg('手绘构图', 'Sketch a composition')}</h2>
        <button
          type="button"
          className="fo-icon-button"
          disabled={busy}
          aria-label="关闭图片编辑"
          onClick={close}
        >
          <Icon name="x" />
        </button>
      </header>
      {doc ? (
        <>
          <DrawingControls
            sequence={sequence}
            options={options}
            busy={busy}
            canUndo={!!marks.length}
            undo={() => setMarks(marks.slice(0, -1))}
            onChange={change => {
              setOptions(prev => ({ ...prev, ...change }));
              setError('');
            }}
          />
          <div className="fo-art-stage" inert={busy}>
            <DrawingSurface
              canvas={canvas}
              doc={doc}
              marks={marks}
              tool={tool}
              color={color}
              size={size}
              text={words}
              rows={rows}
              cols={cols}
              crop={crop}
              onCrop={setCrop}
              add={mark => setMarks(list => [...list, mark])}
            />
          </div>
          <footer>
            <span>
              {doc.width} × {doc.height}
            </span>
            <button
              className="fo-primary-button"
              type="button"
              onClick={() => void save()}
              disabled={busy || (tool === 'crop' && !crop)}
            >
              {busy
                ? '正在保存…'
                : tool === 'grid'
                  ? '切分并放入画布'
                  : tool === 'crop'
                    ? '另存裁切图'
                    : '保存到画布'}
            </button>
          </footer>
        </>
      ) : (
        !error && <p role="status">正在读取图片…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
