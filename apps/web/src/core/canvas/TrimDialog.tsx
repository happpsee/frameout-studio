import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { Card } from '../../types';
import { closeOnBackdropClick } from '../../ui/dialog';
import Icon from '../../ui/Icon';
import { MIN_TRIM, type TrimRange } from './trim-range';
import { useTrimPreview } from './useTrimPreview';
import TrimSelection from './TrimSelection';
import './TrimDialog.css';

/** The source stays untouched until a new clip has been made and placed on the canvas. */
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
  const [duration, setDuration] = useState(card.duration || 0);
  const [range, setRange] = useState<TrimRange>({ start: 0, end: duration });
  const [busy, setBusy] = useState(false);
  const preview = useTrimPreview(range);
  const { problem, setProblem } = preview;
  const disabled = busy || duration < MIN_TRIM;
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  function change(next: TrimRange, edge: keyof TrimRange) {
    preview.stop();
    setProblem('');
    setRange(next);
    if (preview.video.current) preview.video.current.currentTime = next[edge];
  }
  const cut = async () => {
    if (disabled) return;
    preview.stop();
    setBusy(true);
    setProblem('');
    try {
      await onCut(range);
      onClose();
    } catch {
      setProblem(
        msg(
          '没能剪出片段，选区已保留。请检查素材后重试。',
          'Could not create the clip. Your selection is saved here. Check the video and try again.',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  const playing = preview.state === 'playing';
  const playLabel = playing
    ? msg('暂停', 'Pause')
    : preview.state === 'paused'
      ? msg('继续播放', 'Resume')
      : msg('播放这一段', 'Play selection');
  return (
    <dialog
      ref={dialog}
      className="fo-trim-dialog"
      aria-labelledby="fo-trim-heading"
      onCancel={busy ? event => event.preventDefault() : onClose}
      onClick={busy ? undefined : closeOnBackdropClick(onClose)}
    >
      <div className="fo-trim-head">
        <h2 id="fo-trim-heading" title={card.name}>
          {msg('剪一段 · ', 'Trim · ')}
          {card.name}
        </h2>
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
      <video
        ref={preview.video}
        className="fo-trim-video"
        src={card.src}
        playsInline
        preload="auto"
        onError={preview.failed}
        onPause={preview.pause}
        onEnded={() => preview.stop()}
        onTimeUpdate={event => {
          if (playing && event.currentTarget.currentTime >= range.end) preview.stop();
        }}
        onLoadedMetadata={event => {
          const seconds = event.currentTarget.duration;
          if (!duration && Number.isFinite(seconds) && seconds > 0) {
            setDuration(seconds);
            setRange({ start: 0, end: seconds });
          }
        }}
      />
      <TrimSelection
        card={card}
        duration={duration}
        range={range}
        disabled={disabled}
        onChange={change}
        onGrab={() => preview.stop()}
      />
      <div className="fo-trim-foot">
        <span>
          {duration >= MIN_TRIM ? (
            <>
              {range.start.toFixed(1)} – {range.end.toFixed(1)} {msg('秒', 's')} · {msg('共 ', '')}
              {(range.end - range.start).toFixed(1)} {msg('秒', 's')}
            </>
          ) : duration > 0 ? (
            msg('视频短于 0.1 秒', 'Video under 0.1 s')
          ) : (
            msg('正在读取视频…', 'Loading video…')
          )}
        </span>
        <button type="button" disabled={disabled} onClick={() => void preview.toggle()}>
          <Icon name={playing ? 'pause' : 'play'} />
          {playLabel}
        </button>
        <button type="button" className="is-primary" disabled={disabled} onClick={() => void cut()}>
          {busy ? msg('正在剪…', 'Trimming…') : msg('剪出新片段', 'Create clip')}
        </button>
      </div>
      {problem && (
        <p className="fo-trim-note" role="alert">
          {problem}
        </p>
      )}
      <p className="fo-trim-note">
        {msg(
          '拖动两端或用方向键微调。新片段放在原视频右边，原视频不变。',
          'Drag the handles or use the arrow keys. The new clip appears beside the original.',
        )}
      </p>
    </dialog>
  );
}
