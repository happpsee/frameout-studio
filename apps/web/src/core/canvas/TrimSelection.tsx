import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { msg } from '../../i18n';
import type { Card } from '../../types';
import { Frames } from '../film/TimelineLanes';
import { useFilmstrip, useStillSpans } from '../film/timeline-media';
import { MIN_TRIM, moveTrim, type TrimRange } from './trim-range';

type Edge = keyof TrimRange;
type Drag = { id: number; part: Edge | 'move'; x: number; range: TrimRange; scale: number };

export default function TrimSelection({
  card,
  duration,
  range,
  disabled,
  onChange,
  onGrab,
}: {
  card: Card;
  duration: number;
  range: TrimRange;
  disabled: boolean;
  onChange: (range: TrimRange, edge: Edge) => void;
  onGrab: () => void;
}) {
  const strip = useFilmstrip(card);
  const stills = useStillSpans(card) ?? [];
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = track.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = width / Math.max(duration, MIN_TRIM);
  const grab = (event: PointerEvent, part: Edge | 'move') => {
    event.stopPropagation();
    if (disabled || drag.current || event.button !== 0 || !scale) return;
    onGrab();
    track.current!.setPointerCapture(event.pointerId);
    drag.current = { part, id: event.pointerId, x: event.clientX, range, scale };
  };
  function limit(pick: TrimRange, edge: Edge) {
    return edge === 'start' ? [0, pick.end - MIN_TRIM] : [pick.start + MIN_TRIM, duration];
  }
  function resize(pick: TrimRange, edge: Edge, value: number) {
    const [min, max] = limit(pick, edge);
    onChange({ ...pick, [edge]: Math.max(min, Math.min(max, value)) }, edge);
  }
  const move = (event: PointerEvent) => {
    const from = drag.current;
    if (!from || from.id !== event.pointerId || disabled) return;
    const delta = (event.clientX - from.x) / from.scale;
    if (from.part === 'move') onChange(moveTrim(from.range, delta, duration), 'start');
    else resize(from.range, from.part, from.range[from.part] + delta);
  };
  function handle(edge: Edge) {
    const [min, max] = limit(range, edge);
    return (
      <span
        className={'fo-trim-grip is-' + edge}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-label={edge === 'start' ? msg('起点', 'Start') : msg('终点', 'End')}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={range[edge]}
        aria-valuetext={range[edge].toFixed(1) + msg(' 秒', ' s')}
        onPointerDown={event => grab(event, edge)}
        onKeyDown={event => {
          if (disabled) return;
          const step = event.shiftKey ? 1 : MIN_TRIM;
          const at = range[edge];
          const keys: Record<string, number> = {
            Home: min,
            End: max,
            ArrowLeft: at - step,
            ArrowRight: at + step,
            ArrowUp: at + step,
            ArrowDown: at - step,
          };
          if (!Object.hasOwn(keys, event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          resize(range, edge, Math.round(keys[event.key] * 1e6) / 1e6);
        }}
      />
    );
  }
  return (
    <div
      className="fo-trim-strip"
      ref={track}
      onPointerMove={move}
      onLostPointerCapture={event => {
        if (drag.current?.id === event.pointerId) drag.current = null;
      }}
    >
      {strip && width > 0 && <Frames strip={strip} from={0} duration={duration} scale={scale} />}
      {stills.map(span => (
        <span
          key={span.from}
          className="fo-shot-still"
          title={msg('画面几乎不动', 'Very little motion')}
          style={{ left: span.from * scale, width: (span.to - span.from) * scale }}
        />
      ))}
      <span className="fo-trim-shade" style={{ left: 0, width: range.start * scale }} />
      <span className="fo-trim-shade" style={{ left: range.end * scale, right: 0 }} />
      {duration >= MIN_TRIM && (
        <span
          className={
            (range.end - range.start) * scale < 36 ? 'fo-trim-range is-tight' : 'fo-trim-range'
          }
          style={{ left: range.start * scale, width: (range.end - range.start) * scale }}
          onPointerDown={event => grab(event, 'move')}
        >
          {handle('start')}
          {handle('end')}
        </span>
      )}
    </div>
  );
}
