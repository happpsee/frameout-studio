// 局部修改: paint over the part of a picture to change, say how, and a new picture is made
// beside it. Painting nothing changes the whole picture (light, expression, angle).
import { useRef, useState, type PointerEvent } from 'react';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { usableReference } from '../generation/consistency';
import type { Card } from '../../types';
import ArchiveDialog from '../project/ArchiveDialog';
import { formatYuan } from '../generation/pricing';
import { markedCopy, PART_PRESETS } from '../generation/part-edit';
import './PartEditDialog.css';

type Props = {
  card: Card;
  /** About what the new picture costs, with or without the marked copy; null when unknown. */
  price: (painted: boolean) => number | null;
  onSubmit: (ask: string, marked: Blob | null) => void;
  onClose: () => void;
};

export default function PartEditDialog({ card, price, onSubmit, onClose }: Props) {
  const mask = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [painted, setPainted] = useState(false);
  const [brush, setBrush] = useState(6);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const cost = price(painted);

  const sizeMask = (image: HTMLImageElement) => {
    const canvas = mask.current!;
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
  };
  const paint = (event: PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const box = canvas.getBoundingClientRect();
    const point = {
      x: ((event.clientX - box.left) / box.width) * canvas.width,
      y: ((event.clientY - box.top) / box.height) * canvas.height,
    };
    const context = canvas.getContext('2d')!;
    context.strokeStyle = '#ff2020';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = (brush / 100) * canvas.width;
    context.beginPath();
    const from = last.current ?? point;
    context.moveTo(from.x, from.y);
    context.lineTo(point.x, point.y);
    context.stroke();
    last.current = point;
    setPainted(true);
  };
  const clear = () => {
    const canvas = mask.current!;
    canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height);
    setPainted(false);
  };
  const submit = async () => {
    setBusy(true);
    try {
      onSubmit(ask.trim(), painted ? await markedCopy(card.src, mask.current!) : null);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ArchiveDialog
      title={msg('局部修改', 'Change part of the picture')}
      busy={busy}
      onClose={onClose}
    >
      <div className="fo-part-edit">
        <p>
          {msg(
            '在图上涂出要改的地方，再写怎么改；不涂就改整张（打光、表情、角度）。新图放在原图旁边，原图不动。',
            'Paint over what to change and say how; paint nothing to change the whole picture. The new picture goes beside the old one.',
          )}
        </p>
        <div className="fo-part-stage">
          <img src={card.src} alt={card.name} onLoad={event => sizeMask(event.currentTarget)} />
          <canvas
            ref={mask}
            aria-label={msg('涂出要改的地方', 'Paint over what to change')}
            onPointerDown={event => {
              event.currentTarget.setPointerCapture(event.pointerId);
              last.current = null;
              paint(event);
            }}
            onPointerMove={event => {
              if (event.buttons) paint(event);
            }}
            onPointerUp={() => (last.current = null)}
          />
        </div>
        <div className="fo-part-brush">
          <label>
            {msg('笔刷', 'Brush')}
            <input
              type="range"
              min={2}
              max={16}
              value={brush}
              onChange={event => setBrush(Number(event.target.value))}
            />
          </label>
          <button type="button" disabled={!painted} onClick={clear}>
            {msg('清除涂抹', 'Clear')}
          </button>
        </div>
        <div className="fo-part-presets">
          {PART_PRESETS.map(group => (
            <div key={group.group}>
              <span>{group.group}</span>
              {group.items.map(item => (
                <button key={item.label} type="button" onClick={() => setAsk(item.ask)}>
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
        <textarea
          rows={2}
          aria-label={msg('怎么改', 'What to change')}
          placeholder={
            painted
              ? msg('涂的地方改成什么？比如：换成一把黑伞', 'What should the painted part become?')
              : msg('整张怎么改？或者先在图上涂出要改的地方', 'How should the picture change?')
          }
          value={ask}
          onChange={event => setAsk(event.target.value)}
        />
        <button
          type="button"
          className="is-primary"
          disabled={!ask.trim() || busy}
          onClick={() => void submit()}
        >
          {msg('生成新图', 'Make the new picture')}
          {cost !== null && ` ≈${formatYuan(cost)}`}
        </button>
      </div>
    </ArchiveDialog>
  );
}

/** The 局部修改 button on a picture's action bar, and its dialog. */
export function PartEditButton(props: {
  card: Card;
  busy: boolean;
  price: Props['price'];
  run: Props['onSubmit'];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="fo-small-button"
        disabled={props.busy || !usableReference(props.card)}
        onClick={() => setOpen(true)}
      >
        <Icon name="sparkles" />
        <span>{msg('局部修改', 'Change part')}</span>
      </button>
      {open && (
        <PartEditDialog
          card={props.card}
          price={props.price}
          onSubmit={props.run}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
