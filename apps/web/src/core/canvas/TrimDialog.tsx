import { msg } from '../../i18n';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Card } from '../../types';
import { closeOnBackdropClick } from '../../ui/dialog';
import Icon from '../../ui/Icon';
import { useFilmstrip, useStillSpans } from '../film/timeline-media';
import { Frames } from '../film/TimelineLanes';
import { moveTrim, normalizeTrim, type TrimRange } from './trim-range';
import './TrimDialog.css';

const STRIP = 620;
const tenth = (seconds: number) => (Math.round(seconds * 10) / 10).toFixed(1);

/**
 * Cuts a piece out of a video card into a new card: drag the two ends of the range over the
 * video's frames, or the middle to move it; play it to check, then cut. The video stays as it is.
 */
export default function TrimDialog({
  card,
  onClose,
  onCut,
}: {
  card: Card;
  onClose: () => void;
  onCut: (range: TrimRange) => Promise<unknown>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const duration = card.duration ?? 0;
  const [range, setRange] = useState<TrimRange>({ start: 0, end: duration });
  const [busy, setBusy] = useState(false);
  const strip = useFilmstrip(card);
  const stills = useStillSpans(card) ?? [];
  const scale = STRIP / Math.max(duration, 0.1);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  const show = (seconds: number) => {
    if (video.current) video.current.currentTime = seconds;
  };
  const grab = (event: PointerEvent, part: 'start' | 'end' | 'move') => {
    event.preventDefault();
    const x = event.clientX;
    const from = range;
    video.current?.pause();
    const onMove = (next: globalThis.PointerEvent) => {
      const delta = (next.clientX - x) / scale;
      const moved =
        part === 'move'
          ? moveTrim(from, delta, duration)
          : normalizeTrim({ ...from, [part]: from[part] + delta }, duration);
      setRange(moved);
      show(part === 'end' ? moved.end : moved.start);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const play = () => {
    const element = video.current;
    if (!element) return;
    element.currentTime = range.start;
    void element.play();
    const stop = () => {
      if (element.currentTime >= range.end) element.pause();
      else requestAnimationFrame(stop);
    };
    requestAnimationFrame(stop);
  };
  const cut = async () => {
    setBusy(true);
    try {
      await onCut(range);
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="fo-trim-dialog"
      aria-labelledby="fo-trim-heading"
      onCancel={busy ? event => event.preventDefault() : onClose}
      onClick={busy ? undefined : closeOnBackdropClick(onClose)}
    >
      <div className="fo-trim-head">
        <h2 id="fo-trim-heading">剪一段：{card.name}</h2>
        <button
          type="button"
          className="fo-icon-button"
          aria-label={msg('关闭', 'Close')}
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>
      <video ref={video} className="fo-trim-video" src={card.src} playsInline preload="auto" />
      <div className="fo-trim-strip" style={{ width: STRIP }}>
        {strip && <Frames strip={strip} from={0} duration={duration} scale={scale} />}
        {stills.map(span => (
          <span
            key={span.from}
            className="fo-shot-still"
            title="画面几乎不动"
            style={{ left: span.from * scale, width: (span.to - span.from) * scale }}
          />
        ))}
        <span className="fo-trim-shade" style={{ left: 0, width: range.start * scale }} />
        <span className="fo-trim-shade" style={{ left: range.end * scale, right: 0 }} />
        <span
          className="fo-trim-range"
          style={{ left: range.start * scale, width: (range.end - range.start) * scale }}
          onPointerDown={event => grab(event, 'move')}
        >
          <span
            className="fo-trim-grip is-start"
            aria-label="起点"
            onPointerDown={event => {
              event.stopPropagation();
              grab(event, 'start');
            }}
          />
          <span
            className="fo-trim-grip is-end"
            aria-label="终点"
            onPointerDown={event => {
              event.stopPropagation();
              grab(event, 'end');
            }}
          />
        </span>
      </div>
      <div className="fo-trim-foot">
        <span>
          从 {tenth(range.start)} 秒到 {tenth(range.end)} 秒 · 共 {tenth(range.end - range.start)}{' '}
          {msg('秒', 's')}
        </span>
        <button type="button" onClick={play}>
          <Icon name="play" />
          播放这一段
        </button>
        <button type="button" className="is-primary" disabled={busy} onClick={() => void cut()}>
          {busy ? '正在剪…' : '剪出新片段'}
        </button>
      </div>
      <p className="fo-trim-note">剪出来的是一张新卡片，放在原视频右边并连着它；原视频不变。</p>
    </dialog>
  );
}
