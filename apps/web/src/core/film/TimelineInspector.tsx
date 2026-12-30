import { msg } from '../../i18n';
import type { Card, FilmMusic, Shot, SoundClip } from '../../types';
import type { ReactNode } from 'react';
import Icon from '../../ui/Icon';
import { useStillSpans } from './timeline-media';

// The numbers of what is picked on the timeline, for exact edits, and the one-click fixes.

const round = (value: number) => Math.round(value * 100) / 100;

function NumberField({
  label,
  value,
  step = 0.1,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="fo-inspector-field">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        step={step}
        value={round(value)}
        onChange={event => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
    </label>
  );
}

function Loudness({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <label className="fo-inspector-field">
      <span>
        {msg('音量', 'Volume')}
        {Math.round(value * 100)}%
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(value * 100)}
        onChange={event => onChange(Number(event.target.value) / 100)}
      />
    </label>
  );
}

export type ShotActions = {
  trim: (patch: { from?: number; duration?: number; hold?: boolean }) => void;
  /** Sets how long the shot plays, letting it run past its video on the last frame. */
  hold: (duration: number) => void;
  fades: (patch: { fadeIn?: number; fadeOut?: number }) => void;
  /** Takes the stretch from `start` to `end` seconds into the shot out of the film. */
  cut: (start: number, end: number) => void;
  volume: (value: number) => void;
  move: (direction: -1 | 1) => void;
  remove: () => void;
  preview: () => void;
};

export function ShotInspector({
  shot,
  card,
  number,
  count,
  start,
  actions,
  children,
}: {
  shot: Shot;
  card: Card;
  number: number;
  count: number;
  start: number;
  actions: ShotActions;
  children?: ReactNode;
}) {
  const from = shot.from ?? 0;
  const volume = shot.volume ?? 1;
  return (
    <div className="fo-inspector" aria-label="镜头设置">
      <strong title={card.name}>
        镜头 {number} · {card.name}
      </strong>
      <span className="fo-inspector-note">
        在成片第 {round(start)} {msg('秒', 's')}
      </span>
      {children}
      <NumberField
        label={msg('时长', 'Duration')}
        value={shot.duration}
        onChange={duration => actions.trim({ duration })}
      />
      {card.kind === 'video' && (
        <NumberField
          label="从素材第几秒"
          value={from}
          onChange={value => actions.trim({ from: value })}
        />
      )}
      {card.kind === 'video' && (
        <div className="fo-inspector-row">
          <Loudness value={volume} onChange={actions.volume} />
          <button
            type="button"
            aria-pressed={volume === 0}
            onClick={() => actions.volume(volume ? 0 : 1)}
          >
            {volume ? '静音' : '取消静音'}
          </button>
        </div>
      )}
      <div className="fo-inspector-row">
        <NumberField
          label="淡入"
          value={shot.fadeIn ?? 0}
          onChange={fadeIn => actions.fades({ fadeIn })}
        />
        <NumberField
          label="淡出"
          value={shot.fadeOut ?? 0}
          onChange={fadeOut => actions.fades({ fadeOut })}
        />
      </div>
      {card.kind === 'video' && card.duration ? (
        <NumberField
          label="结尾停留（定住最后一帧）"
          value={Math.max(0, from + shot.duration - card.duration)}
          onChange={hold => actions.hold(card.duration! - from + hold)}
        />
      ) : null}
      <StillFixes shot={shot} card={card} actions={actions} />
      <div className="fo-inspector-row">
        <button
          type="button"
          aria-label={msg('镜头前移', 'Move shot earlier')}
          disabled={number === 1}
          onClick={() => actions.move(-1)}
        >
          <Icon name="chevron-left" />
        </button>
        <button
          type="button"
          aria-label={msg('镜头后移', 'Move shot later')}
          disabled={number === count}
          onClick={() => actions.move(1)}
        >
          <Icon name="chevron-right" />
        </button>
        <button type="button" onClick={actions.preview}>
          {msg('预览', 'Preview')}
        </button>
        <button
          type="button"
          aria-label={msg('从成片移除', 'Remove from film')}
          onClick={actions.remove}
        >
          <Icon name="trash" />
        </button>
      </div>
    </div>
  );
}

/**
 * One-click cuts of where the picture stands still: at the start or end of what the shot shows,
 * or the longest still stretch in its middle.
 */
function StillFixes({ shot, card, actions }: { shot: Shot; card: Card; actions: ShotActions }) {
  const stills = useStillSpans(card, shot) ?? [];
  const from = shot.from ?? 0;
  const end = from + shot.duration;
  const head = stills.find(span => span.from <= from + 0.1 && span.to > from + 0.3);
  const tail = stills.find(span => span.to >= end - 0.1 && span.from < end - 0.3);
  // Keep at least half a second after an automatic cut. A detected stretch
  // can extend far beyond either edge of this particular shot.
  const removable = Math.max(0, shot.duration - 0.5);
  const startCut = head ? Math.min(head.to - from, removable) : 0;
  const endCut = tail ? Math.min(end - tail.from, removable) : 0;
  const middle = stills
    .filter(span => span.from > from + 0.3 && span.to < end - 0.3 && span.to - span.from >= 0.8)
    .sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  return (
    <>
      {startCut > 0 && (
        <button
          type="button"
          className="fo-inspector-fix"
          onClick={() =>
            actions.trim({
              from: from + startCut,
              duration: shot.duration - startCut,
              hold: end > (card.duration ?? Infinity),
            })
          }
        >
          剪掉开头定格 {round(startCut)} {msg('秒', 's')}
        </button>
      )}
      {middle && (
        <button
          type="button"
          className="fo-inspector-fix"
          title="把镜头拆开，去掉中间画面不动的这一段"
          onClick={() => actions.cut(middle.from - from, middle.to - from)}
        >
          剪掉中间定格 {round(middle.to - middle.from)} {msg('秒', 's')}
        </button>
      )}
      {endCut > 0 && (
        <button
          type="button"
          className="fo-inspector-fix"
          onClick={() => actions.trim({ duration: shot.duration - endCut })}
        >
          剪掉结尾定格 {round(endCut)} {msg('秒', 's')}
        </button>
      )}
    </>
  );
}

export function SoundInspector({
  clip,
  card,
  at,
  follows,
  onChange,
  onFollow,
  onRemove,
}: {
  clip: SoundClip;
  card?: Card;
  /** Where the clip plays in the film. */
  at: number;
  /** The number of the shot it follows, if any. */
  follows: number | null;
  onChange: (patch: Partial<SoundClip> & { at?: number }) => void;
  onFollow: (follow: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <div className="fo-inspector" aria-label={msg('声音设置', 'Audio settings')}>
      <strong title={card?.name}>{card?.name ?? '声音'}</strong>
      <NumberField label="放在成片第几秒" value={at} onChange={value => onChange({ at: value })} />
      <NumberField label="从素材第几秒" value={clip.from} onChange={from => onChange({ from })} />
      <NumberField label="长度" value={clip.length} onChange={length => onChange({ length })} />
      <div className="fo-inspector-row" role="group" aria-label={msg('和原声的关系', 'Mix mode')}>
        {(['replace', 'mix'] as const).map(mode => (
          <button
            key={mode}
            type="button"
            aria-pressed={clip.mode === mode}
            onClick={() => onChange({ mode })}
          >
            {mode === 'replace' ? msg('替换原声', 'Replace original') : msg('叠加', 'Mix')}
          </button>
        ))}
      </div>
      <Loudness value={clip.volume} onChange={volume => onChange({ volume })} />
      <NumberField
        label="淡入秒数"
        value={clip.fadeIn ?? 0}
        onChange={fadeIn => onChange({ fadeIn })}
      />
      <NumberField
        label="淡出秒数"
        value={clip.fadeOut ?? 0}
        onChange={fadeOut => onChange({ fadeOut })}
      />
      <label className="fo-inspector-check" title="镜头被裁剪或挪动时，这段声音跟着画面一起走">
        <input
          type="checkbox"
          checked={follows !== null}
          onChange={event => onFollow(event.target.checked)}
        />
        {follows !== null ? `跟随镜头 ${follows}` : '跟随所在镜头'}
      </label>
      <button
        type="button"
        aria-label={msg('删除这段声音', 'Delete audio clip')}
        onClick={onRemove}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}

export function MusicInspector({
  music,
  card,
  loops,
  onChange,
  onRemove,
}: {
  music: FilmMusic;
  card?: Card;
  /** How many times the music plays under the film. */
  loops: number;
  onChange: (patch: Partial<FilmMusic>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="fo-inspector" aria-label="背景音乐设置">
      <strong title={card?.name}>背景音乐 · {card?.name ?? '音频'}</strong>
      <span className="fo-inspector-note">
        {loops > 1 ? `比成片短，重复 ${loops} 遍` : '铺满整部成片，结尾处截断'}
      </span>
      <Loudness value={music.volume} onChange={volume => onChange({ volume })} />
      <NumberField
        label="淡入秒数"
        value={music.fadeIn}
        onChange={fadeIn => onChange({ fadeIn })}
      />
      <NumberField
        label="淡出秒数"
        value={music.fadeOut}
        onChange={fadeOut => onChange({ fadeOut })}
      />
      <NumberField label="成片第几秒进" value={music.at ?? 0} onChange={at => onChange({ at })} />
      <NumberField label="从音乐第几秒" value={music.from} onChange={from => onChange({ from })} />
      <div className="fo-inspector-row" role="group" aria-label="对齐方式">
        {(['start', 'end'] as const).map(align => (
          <button
            key={align}
            type="button"
            aria-pressed={music.align === align}
            title={align === 'start' ? '音乐从成片开头开始' : '音乐的结尾落在成片结尾'}
            onClick={() => onChange({ align })}
          >
            {align === 'start' ? '对齐开头' : '对齐结尾'}
          </button>
        ))}
      </div>
      <button type="button" onClick={onRemove}>
        去掉背景音乐
      </button>
    </div>
  );
}
