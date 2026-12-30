import { msg } from '../../i18n';
import { useEffect, useRef, useSyncExternalStore, type PointerEvent } from 'react';
import type { Card, ProjectState, Shot, SoundClip } from '../../types';
import { thumbnails } from '../canvas/thumbnails';
import {
  PEAK_RATE,
  useFilmstrip,
  useSoundPeaks,
  useStillSpans,
  type Filmstrip,
} from './timeline-media';
import { soundAt } from './sound-clips';

// The lanes of the film timeline, drawn to scale: the picture, each shot's own sound, sounds
// tied to a shot's picture (effects, lines) and free sounds (music).

export type TimelinePick = {
  kind: 'shot' | 'sound' | 'music' | 'subtitle';
  id: string;
} | null;
export type GrabShot = (event: PointerEvent, shot: Shot, part: 'move' | 'start' | 'end') => void;
export type GrabSound = (event: PointerEvent, clip: SoundClip) => void;
/** Picks a shot or sound without dragging: a click, or Enter on the focused block. */
export type OnPick = (pick: TimelinePick) => void;

type LaneProps = {
  project: ProjectState;
  starts: Map<string, number>;
  scale: number;
  pick: TimelinePick;
};

const cardOf = (project: ProjectState, id: string) => project.cards.find(card => card.id === id);

export function PictureLane({
  project,
  starts,
  scale,
  pick,
  ghost,
  onGrab,
  onPick,
  onOpen,
}: LaneProps & {
  ghost: { id: string; dx: number } | null;
  onGrab: GrabShot;
  onPick: OnPick;
  onOpen: (card: Card) => void;
}) {
  return (
    <div className="fo-lane" aria-label="画面轨">
      {project.sequence.map((shot, index) => {
        const card = cardOf(project, shot.cardId);
        if (!card) return null;
        const picked = pick?.kind === 'shot' && pick.id === shot.id;
        return (
          <ShotBlock
            key={shot.id}
            shot={shot}
            card={card}
            number={index + 1}
            left={starts.get(shot.id)! * scale + (ghost?.id === shot.id ? ghost.dx : 0)}
            scale={scale}
            picked={picked}
            lifted={ghost?.id === shot.id}
            onGrab={onGrab}
            onPick={onPick}
            onOpen={onOpen}
          />
        );
      })}
    </div>
  );
}

function ShotBlock({
  shot,
  card,
  number,
  left,
  scale,
  picked,
  lifted,
  onGrab,
  onPick,
  onOpen,
}: {
  shot: Shot;
  card: Card;
  number: number;
  left: number;
  scale: number;
  picked: boolean;
  lifted: boolean;
  onGrab: GrabShot;
  onPick: OnPick;
  onOpen: (card: Card) => void;
}) {
  const thumbnail = useSyncExternalStore(thumbnails.subscribe, () => thumbnails.peek(card));
  useEffect(() => thumbnails.request(card), [card]);
  const image = card.kind === 'image' ? card.src : (card.poster ?? thumbnail?.src);
  const strip = useFilmstrip(card, shot);
  const stills = useStillSpans(card, shot) ?? [];
  const from = shot.from ?? 0;
  return (
    <div
      className={`fo-shot-clip${picked ? ' is-picked' : ''}${lifted ? ' is-lifted' : ''}`}
      style={{
        left,
        width: shot.duration * scale,
        backgroundImage: image ? `url("${image}")` : undefined,
      }}
      onPointerDown={event => onGrab(event, shot, 'move')}
      onDoubleClick={() => onOpen(card)}
    >
      {strip && <Frames strip={strip} from={from} duration={shot.duration} scale={scale} />}
      {(shot.fadeIn ?? 0) > 0 && (
        <span className="fo-fade is-in" style={{ width: shot.fadeIn! * scale }} />
      )}
      {(shot.fadeOut ?? 0) > 0 && (
        <span className="fo-fade is-out" style={{ width: shot.fadeOut! * scale }} />
      )}
      {card.kind === 'video' && card.duration && from + shot.duration > card.duration + 0.01 && (
        <span
          className="fo-shot-hold"
          title="视频已经放完，这几秒定住最后一帧"
          style={{ width: (from + shot.duration - card.duration) * scale }}
        />
      )}
      <button
        type="button"
        className="fo-shot-label"
        aria-label={msg(`镜头 ${number}：${card.name}`, `Shot ${number}: ${card.name}`)}
        aria-pressed={picked}
        onClick={() => onPick({ kind: 'shot', id: shot.id })}
      >
        {number}
      </button>
      {stills.map(span => {
        const start = Math.max(span.from, from);
        const end = Math.min(span.to, from + shot.duration);
        return end - start > 0.2 ? (
          <span
            key={span.from}
            className="fo-shot-still"
            title={`这 ${(end - start).toFixed(1)} 秒画面几乎不动`}
            style={{ left: (start - from) * scale, width: (end - start) * scale }}
          />
        ) : null;
      })}
      {picked && (
        <>
          <span
            className="fo-trim-handle is-start"
            aria-hidden="true"
            onPointerDown={event => onGrab(event, shot, 'start')}
          />
          <span
            className="fo-trim-handle is-end"
            aria-hidden="true"
            onPointerDown={event => onGrab(event, shot, 'end')}
          />
        </>
      )}
    </div>
  );
}

export function OwnSoundLane({ project, starts, scale }: LaneProps) {
  return (
    <div className="fo-lane" aria-label={msg('原声轨', 'Original sound track')}>
      {project.sequence.map(shot => (
        <Wave
          key={shot.id}
          card={cardOf(project, shot.cardId)}
          from={shot.from ?? 0}
          length={shot.duration}
          left={starts.get(shot.id)! * scale}
          width={shot.duration * scale}
          volume={shot.volume ?? 1}
        />
      ))}
    </div>
  );
}

function Wave({
  card,
  from,
  length,
  left,
  width,
  volume,
}: {
  card?: Card;
  from: number;
  length: number;
  left: number;
  width: number;
  volume: number;
}) {
  const values = useSoundPeaks(card?.kind === 'image' ? undefined : card);
  const first = Math.floor(from * PEAK_RATE);
  const slice = values?.subarray(first, first + Math.ceil(length * PEAK_RATE)) ?? [];
  const path = Array.from(slice, (peak, x) => `M${x} ${10 - peak * 10}V${10 + peak * 10}`).join('');
  return (
    <div
      className={`fo-wave${volume === 0 ? ' is-muted' : ''}`}
      style={{ left, width, opacity: 0.35 + 0.65 * volume }}
    >
      {slice.length > 0 && (
        <svg viewBox={`0 0 ${slice.length} 20`} preserveAspectRatio="none" aria-hidden="true">
          <path d={path} />
        </svg>
      )}
      {volume === 0 && <span>已静音</span>}
    </div>
  );
}

export function SoundClipsLane({
  project,
  scale,
  pick,
  clips,
  label,
  empty,
  onGrab,
  onPick,
  music = [],
}: Omit<LaneProps, 'starts'> & {
  clips: SoundClip[];
  label: string;
  empty: string;
  onGrab: GrabSound;
  onPick: OnPick;
  /** The background music, laid out under the film, drawn under the other clips. */
  music?: SoundClip[];
}) {
  const total = Math.max(...clips.map(clip => clip.length), 1);
  return (
    <div className="fo-lane" aria-label={label}>
      {!clips.length && !music.length && <span className="fo-lane-empty">{empty}</span>}
      {music.map((piece, index) => (
        <MusicPiece
          key={piece.id}
          piece={piece}
          name={index === 0 ? `背景音乐 · ${Math.round(piece.volume * 100)}%` : '↻'}
          scale={scale}
          picked={pick?.kind === 'music'}
          onPick={onPick}
        />
      ))}
      {clips.map(clip => {
        const card = cardOf(project, clip.cardId);
        const shot = clip.follow && project.sequence.findIndex(s => s.id === clip.follow!.shotId);
        return (
          <button
            key={clip.id}
            type="button"
            className={`fo-sound-block is-${clip.mode}${pick?.kind === 'sound' && pick.id === clip.id ? ' is-picked' : ''}`}
            style={{
              left: soundAt(clip, project.sequence) * scale,
              width: Math.max(4, clip.length * scale),
              // Shorter clips sit on top, so one under a long clip can still be grabbed.
              zIndex: Math.round(100 - (clip.length / total) * 99),
            }}
            title={`${card?.name ?? '声音'} · ${clip.mode === 'replace' ? '替换原声' : '叠加'}`}
            onPointerDown={event => onGrab(event, clip)}
            onClick={() => onPick({ kind: 'sound', id: clip.id })}
          >
            {typeof shot === 'number' && shot >= 0 ? `⛓${shot + 1} ` : ''}
            {card?.name ?? '声音'}
          </button>
        );
      })}
    </div>
  );
}

/** The shot's picture as a strip of frames, each at its own shape, taken at the time it covers. */
export function Frames({
  strip,
  from,
  duration,
  scale,
}: {
  strip: Filmstrip;
  from: number;
  duration: number;
  scale: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = Math.max(1, Math.round(duration * scale));
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    const first = strip.frames[0];
    if (!element || !context || !first) return;
    const ratio = window.devicePixelRatio || 1;
    const height = element.clientHeight || 36;
    element.width = width * ratio;
    element.height = height * ratio;
    context.scale(ratio, ratio);
    const frameWidth = (first.width / first.height) * height;
    const last = strip.frames.length - 1;
    const start = Math.min(last, Math.max(0, Math.ceil((from - strip.offset) / strip.step)));
    const end = Math.min(last, Math.ceil((from + duration - strip.offset) / strip.step) - 1);
    for (let x = 0; x < width; x += frameWidth) {
      const center = x + Math.min(frameWidth, width - x) / 2;
      const time = from + (center / width) * duration;
      const index = Math.floor((time - strip.offset) / strip.step);
      const frame = strip.frames[Math.max(start, Math.min(end, index))];
      context.drawImage(frame, x, 0, frameWidth, height);
    }
  }, [strip, from, duration, width]);
  return <canvas ref={canvas} className="fo-shot-frames" style={{ width }} aria-hidden="true" />;
}

/** One stretch of the background music; a ↻ marks where it starts over. */
function MusicPiece({
  piece,
  name,
  scale,
  picked,
  onPick,
}: {
  piece: SoundClip;
  name: string;
  scale: number;
  picked: boolean;
  onPick: OnPick;
}) {
  const pickMusic = () => onPick({ kind: 'music', id: 'music' });
  return (
    <button
      type="button"
      className={`fo-sound-block is-music${picked ? ' is-picked' : ''}`}
      style={{ left: piece.at * scale, width: Math.max(4, piece.length * scale), zIndex: 0 }}
      title="背景音乐：铺满整部成片，点开调音量、淡入淡出和对齐"
      onPointerDown={event => {
        event.stopPropagation();
        pickMusic();
      }}
      onClick={pickMusic}
    >
      {(piece.fadeIn ?? 0) > 0.1 && (
        <span className="fo-fade is-in" style={{ width: piece.fadeIn! * scale }} />
      )}
      {(piece.fadeOut ?? 0) > 0.1 && (
        <span className="fo-fade is-out" style={{ width: piece.fadeOut! * scale }} />
      )}
      {name}
    </button>
  );
}
