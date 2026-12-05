import { useRef, useState, type PointerEvent } from 'react';
import type { SubtitleRegion } from '@frameout/shared';
type Size = { width: number; height: number };
type Point = { x: number; y: number };
function masked(a: Point, b: Point, frame: Size): SubtitleRegion {
  const x = Math.min(a.x, b.x, frame.width - 3);
  const y = Math.min(a.y, b.y, frame.height - 3);
  return {
    frameWidth: frame.width,
    frameHeight: frame.height,
    x,
    y,
    width: Math.max(2, Math.abs(b.x - a.x)),
    height: Math.max(2, Math.abs(b.y - a.y)),
  };
}
export default function VideoMask({
  url,
  busy,
  mask,
  setMask,
  setError,
}: {
  url: string;
  busy: boolean;
  mask?: SubtitleRegion;
  setMask: (v: SubtitleRegion) => void;
  setError: (s: string) => void;
}) {
  const [frame, setFrame] = useState<Size>({ width: 0, height: 0 });
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const start = useRef<{ p: Point; id: number } | null>(null);
  function position(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(
        1,
        Math.min(frame.width - 1, Math.round(((e.clientX - r.left) / r.width) * frame.width)),
      ),
      y: Math.max(
        1,
        Math.min(frame.height - 1, Math.round(((e.clientY - r.top) / r.height) * frame.height)),
      ),
    };
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (start.current?.id === e.pointerId) setMask(masked(start.current.p, position(e), frame));
  }
  return (
    <>
      <div className="fo-art-stage">
        <div className="fo-repair-frame">
          <video
            ref={video}
            aria-label="源视频画面"
            src={url}
            muted
            playsInline
            preload="auto"
            onLoadedData={e => {
              const v = e.currentTarget;
              setFrame({ width: v.videoWidth, height: v.videoHeight });
              setDuration(Number.isFinite(v.duration) ? v.duration : 0);
            }}
            onError={() => setError('客户端无法预览此视频的编码。')}
          />
          <div
            role="img"
            aria-label="字幕区域选框"
            className="fo-mask-layer"
            onPointerDown={e => {
              if (busy || e.button !== 0 || !e.isPrimary || !frame.width) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              start.current = { id: e.pointerId, p: position(e) };
              drag(e);
            }}
            onPointerMove={drag}
            onPointerUp={e => {
              drag(e);
              start.current = null;
            }}
            onPointerCancel={() => {
              start.current = null;
            }}
          >
            {mask && (
              <i
                className="fo-art-crop"
                style={{
                  left: (mask.x / frame.width) * 100 + '%',
                  top: (mask.y / frame.height) * 100 + '%',
                  width: (mask.width / frame.width) * 100 + '%',
                  height: (mask.height / frame.height) * 100 + '%',
                }}
              />
            )}
          </div>
        </div>
      </div>
      <label>
        查看字幕位置 · {time.toFixed(1)} s
        <input
          aria-label="查看视频帧"
          type="range"
          min={0}
          max={duration}
          step={0.05}
          value={time}
          disabled={busy || !duration}
          onChange={e => {
            const t = Number(e.target.value);
            setTime(t);
            if (video.current) video.current.currentTime = t;
          }}
        />
      </label>
    </>
  );
}
