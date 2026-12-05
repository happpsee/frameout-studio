import { msg } from '../../i18n';
import { useState } from 'react';
import type { Card, ProjectState, SoundClip } from '../../types';
import Icon from '../../ui/Icon';
import {
  cutFromShot,
  moveShot,
  removeShots,
  setShotFades,
  setShotVolume,
  trimShot,
} from './film-commands';
import { filmMusicClips, restoreMusic } from './music';
import { clampSound, followShot, placeSound, shotStarts, soundAt } from './sound-clips';
import { clockLabel } from './time-label';
import { MusicInspector, ShotInspector, SoundInspector } from './TimelineInspector';
import ShotTakePicker from './ShotTakePicker';
import ShotReviews from './ShotReviews';
import { shotTakes, switchShotTake } from './shot-takes';
import type { TimelinePick } from './TimelineLanes';
import { SubtitleInspector } from './TimelineSubtitles';
import type { Recipe } from './useTimelineGestures';

// The film timeline's toolbar, and the settings panel for whatever is picked on it.

export function TimelineTools({
  playhead,
  length,
  picked,
  snap,
  zoom,
  onPlay,
  onSplit,
  onRemove,
  onSnap,
  onZoom,
  onOpenDelivery,
  onToCanvas,
}: {
  playhead: number;
  length: number;
  picked: boolean;
  snap: boolean;
  zoom: number;
  onPlay: () => void;
  onSplit: () => void;
  onRemove: () => void;
  onSnap: () => void;
  onZoom: (zoom: number) => void;
  onOpenDelivery: () => void;
  onToCanvas: () => Promise<unknown>;
}) {
  const [rendering, setRendering] = useState(false);
  return (
    <div className="fo-timeline-tools">
      <button type="button" onClick={onPlay} title="从播放头开始预览成片">
        <Icon name="play" />
        <span>{msg('从这里预览', 'Play from here')}</span>
      </button>
      <button type="button" onClick={onSplit} title="在播放头处拆开镜头（S）">
        {msg('拆分', 'Split')}
      </button>
      <button
        type="button"
        disabled={!picked}
        onClick={onRemove}
        title="删除选中的镜头或声音（Delete）"
      >
        {msg('删除', 'Delete')}
      </button>
      <button type="button" aria-pressed={snap} onClick={onSnap} title="拖动时贴住播放头和切点">
        {msg('吸附', 'Snap')}
      </button>
      <button
        type="button"
        disabled={rendering}
        title="把现在的成片合成一段视频，放到画布上，可以再剪、取帧或当素材"
        onClick={() => {
          setRendering(true);
          void onToCanvas().finally(() => setRendering(false));
        }}
      >
        {rendering ? '正在合成…' : '放回画布'}
      </button>
      <button type="button" onClick={onOpenDelivery}>
        {msg('声音与交付', 'Audio and delivery')}
      </button>
      <span className="fo-timeline-clock">
        {clockLabel(playhead)} / {clockLabel(length)}
      </span>
      <label className="fo-timeline-zoom">
        {msg('缩放', 'Zoom')}
        <input
          type="range"
          min={1}
          max={8}
          step={0.5}
          value={zoom}
          onChange={event => onZoom(Number(event.target.value))}
        />
      </label>
    </div>
  );
}

export function Inspector({
  project,
  pick,
  commit,
  onPreview,
  setPick,
}: {
  project: ProjectState;
  pick: TimelinePick;
  commit: (recipe: Recipe) => void;
  onPreview: (card: Card) => void;
  setPick: (pick: TimelinePick) => void;
}) {
  const starts = shotStarts(project.sequence);
  if (pick?.kind === 'shot') {
    const index = project.sequence.findIndex(shot => shot.id === pick.id);
    const shot = project.sequence[index];
    const card = shot && project.cards.find(item => item.id === shot.cardId);
    if (!shot || !card) return <EmptyInspector />;
    return (
      <ShotInspector
        shot={shot}
        card={card}
        number={index + 1}
        count={project.sequence.length}
        start={starts.get(shot.id)!}
        actions={{
          trim: patch => commit(draft => trimShot(draft, { id: shot.id, ...patch })),
          hold: duration => commit(draft => trimShot(draft, { id: shot.id, duration, hold: true })),
          fades: patch => commit(draft => setShotFades(draft, { id: shot.id, ...patch })),
          cut: (start, end) =>
            commit(draft => {
              cutFromShot(draft, { id: shot.id, start, end });
            }),
          volume: volume => commit(draft => setShotVolume(draft, { id: shot.id, volume })),
          move: direction =>
            commit(draft => moveShot(draft, { id: shot.id, index: index + direction })),
          remove: () => {
            commit(draft => removeShots(draft, [shot.id]));
            setPick(null);
          },
          preview: () => onPreview(card),
        }}
      >
        <ShotTakePicker
          key={`${shot.id}:${card.id}`}
          shot={shot}
          takes={shotTakes(project.cards, card)}
          onPreview={onPreview}
          onApply={id => commit(draft => switchShotTake(draft, shot.id, id))}
        />
        <ShotReviews project={project} update={commit} initialShot={shot.id} />
      </ShotInspector>
    );
  }
  if (pick?.kind === 'subtitle')
    return (
      <SubtitleInspector
        project={project}
        id={pick.id}
        commit={commit}
        onRemoved={() => setPick(null)}
      />
    );
  if (pick?.kind === 'music' && project.music) {
    const music = project.music;
    return (
      <MusicInspector
        music={music}
        card={project.cards.find(item => item.id === music.cardId)}
        loops={filmMusicClips(project).length}
        onChange={patch =>
          commit(draft => {
            // Numbers typed in are kept sensible the same way a saved project is read.
            draft.music = restoreMusic({ ...music, ...patch }, draft.cards) ?? draft.music;
          })
        }
        onRemove={() => {
          commit(draft => void delete draft.music);
          setPick(null);
        }}
      />
    );
  }
  const found =
    pick?.kind === 'sound' ? project.sounds?.find(item => item.id === pick.id) : undefined;
  if (!found) return <EmptyInspector />;
  const clip = found;
  const card = project.cards.find(item => item.id === clip.cardId);
  const follows = clip.follow ? project.sequence.findIndex(s => s.id === clip.follow!.shotId) : -1;
  const change = (make: (draft: ProjectState) => SoundClip) =>
    commit(draft => {
      const index = draft.sounds!.findIndex(item => item.id === clip.id);
      draft.sounds![index] = clampSound(make(draft), card);
    });
  return (
    <SoundInspector
      clip={clip}
      card={card}
      at={soundAt(clip, project.sequence)}
      follows={follows >= 0 ? follows + 1 : null}
      onChange={({ at, ...patch }) =>
        change(draft => {
          const next = { ...clip, ...patch };
          return at === undefined ? next : placeSound(next, at, draft.sequence);
        })
      }
      onFollow={follow => change(draft => followShot(clip, follow, draft.sequence))}
      onRemove={() => {
        commit(draft => void (draft.sounds = draft.sounds?.filter(item => item.id !== clip.id)));
        setPick(null);
      }}
    />
  );
}

const EmptyInspector = () => (
  <div className="fo-inspector is-empty">
    点选镜头或声音，在这里改数值。拖镜头两端裁剪，拖中间换顺序；按 S 在播放头处拆开。
  </div>
);
