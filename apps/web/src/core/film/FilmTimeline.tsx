import type { ImportNarration } from '../canvas/useFileImport';
import { msg } from '../../i18n';
import { shotCount } from '../editor-text';
import { memo, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { produce } from 'immer';
import type { AIConfig, Card, ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { canvasDialogOpen } from '../canvas/useStudioShortcuts';
import { removeShots, splitShot } from './film-commands';
import { filmLength, shotStarts } from './sound-clips';
import { timeLabel } from './time-label';
import { filmMusicClips } from './music';
import { SubtitleHeader, SubtitleLane } from './TimelineSubtitles';
import { OwnSoundLane, PictureLane, SoundClipsLane, type TimelinePick } from './TimelineLanes';
import { Inspector, TimelineTools } from './TimelinePanels';
import { useTimelineGestures, type Recipe } from './useTimelineGestures';
import FilmDeliveryDialog from './FilmDeliveryDialog';
import SpeechReview from './SpeechReview';
import EditAssistant from './EditAssistant';
import './FilmTimeline.css';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  /** For the 剪辑助手, which asks the director. */
  config: AIConfig;
  toast: (message: string) => void;
  /** Plays one card on its own. */
  onPreview: (card: Card) => void;
  /** Plays the film from a second of it. */
  onPlay: (from: number) => void;
  /** Renders the film and puts it on the canvas as a video card. */
  onToCanvas: () => Promise<unknown>;
  onImportNarration?: ImportNarration;
  active?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
};

/** The film as a timeline under the canvas: its shots, their own sound, and placed sounds. */
export default memo(function FilmTimeline(props: Props) {
  const { project, collapsed = false, onToggle } = props;
  return (
    <section
      className={`fo-timeline${collapsed ? ' is-collapsed' : ''}`}
      aria-label={msg('成片', 'Film')}
    >
      <div className="fo-timeline-label">
        {onToggle ? (
          <button
            type="button"
            className="fo-timeline-toggle"
            aria-label={
              collapsed ? msg('展开成片', 'Expand film') : msg('收起成片', 'Collapse film')
            }
            aria-expanded={!collapsed}
            aria-controls="fo-timeline-track"
            onClick={onToggle}
          >
            <Icon name="chevron-down" />
            <strong>{msg('成片', 'Film')}</strong>
          </button>
        ) : (
          <strong>{msg('成片', 'Film')}</strong>
        )}
        <span className="fo-sequence-summary">
          {shotCount(project.sequence.length)} · {timeLabel(filmLength(project.sequence))}
        </span>
      </div>
      <div className="fo-timeline-track" id="fo-timeline-track" hidden={collapsed}>
        {project.sequence.length ? (
          <TimelineEditor {...props} />
        ) : (
          <div className="fo-sequence-empty">
            <span className="fo-empty-film">
              <Icon name="film" />
            </span>
            <span>
              {msg('把喜欢的镜头，放到这里。', 'Add your shots here.')}
              <small>
                {msg('选中素材，点击「加入成片」', 'Select an asset and choose Add to film')}
              </small>
            </span>
            <span className="fo-sequence-arrow">↗</span>
          </div>
        )}
      </div>
    </section>
  );
});

function TimelineEditor({
  project: saved,
  active = true,
  update,
  toast,
  onPreview,
  onPlay,
  onToCanvas,
  onImportNarration,
  config,
}: Props) {
  const [dialog, setDialog] = useState<'review' | 'delivery' | null>(null);
  useEffect(() => {
    if (!active) setDialog(null);
  }, [active]);
  const [pick, setPick] = useState<TimelinePick>(null);
  const [playhead, setPlayhead] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [snap, setSnap] = useState(true);
  const [width, setWidth] = useState(800);
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  /** Runs an edit as one undo step; a refused edit changes nothing and says why. */
  const commit = (recipe: Recipe) => {
    try {
      update(recipe);
    } catch (error) {
      toast(error instanceof Error ? error.message : '没有改动');
    }
  };
  const total = Math.max(filmLength(saved.sequence), 1);
  const scale = (Math.max(width - 24, 200) / total) * zoom;
  const gestures = useTimelineGestures({
    project: saved,
    scale,
    playhead,
    snap,
    commit,
    onPick: setPick,
  });
  // What a drag in progress would make of the film, shown before it is let go.
  const project = gestures.preview ? produce(saved, gestures.preview) : saved;
  const starts = shotStarts(project.sequence);
  const shotAt = project.sequence.find(shot => {
    const start = starts.get(shot.id)!;
    return playhead > start && playhead < start + shot.duration;
  });
  const split = () => {
    const shot = pick?.kind === 'shot' ? project.sequence.find(s => s.id === pick.id) : shotAt;
    if (!shot) return toast('先把播放头放到要拆开的镜头上');
    commit(draft => void splitShot(draft, { id: shot.id, at: playhead - starts.get(shot.id)! }));
  };
  const remove = () => {
    if (!pick) return;
    commit(draft =>
      pick.kind === 'shot'
        ? removeShots(draft, [pick.id])
        : pick.kind === 'music'
          ? void delete draft.music
          : pick.kind === 'subtitle'
            ? void (draft.subtitles = draft.subtitles?.filter(item => item.id !== pick.id))
            : void (draft.sounds = draft.sounds?.filter(clip => clip.id !== pick.id)),
    );
    setPick(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as Element).closest('input,select,textarea,dialog') || canvasDialogOpen())
      return;
    if (event.key === 's' || event.key === 'S') split();
    else if (event.key === 'Delete' || event.key === 'Backspace') remove();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const seek = (event: PointerEvent) => {
    const box = area.current!.getBoundingClientRect();
    const x = event.clientX - box.left + area.current!.scrollLeft - 12;
    setPlayhead(Math.min(total, Math.max(0, x / scale)));
    setPick(null);
  };
  return (
    <div
      className="fo-film-timeline"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={msg('成片时间线', 'Film timeline')}
    >
      <TimelineTools
        playhead={playhead}
        length={filmLength(project.sequence)}
        picked={Boolean(pick)}
        snap={snap}
        zoom={zoom}
        onPlay={() => onPlay(playhead)}
        onSplit={split}
        onRemove={remove}
        onSnap={() => setSnap(!snap)}
        onZoom={setZoom}
        onOpenDelivery={() => setDialog('delivery')}
        onToCanvas={onToCanvas}
      />
      <EditAssistant project={saved} update={update} config={config} toast={toast} />
      {active && dialog === 'review' && (
        <SpeechReview project={saved} update={update} onClose={() => setDialog(null)} />
      )}
      {active && dialog === 'delivery' && (
        <FilmDeliveryDialog
          project={saved}
          update={update}
          shotId={pick?.kind === 'shot' ? pick.id : (shotAt?.id ?? '')}
          onImportNarration={onImportNarration}
          onClose={() => setDialog(null)}
        />
      )}
      <div className="fo-timeline-body">
        <div className="fo-timeline-area" ref={area}>
          <TimelineCanvas
            project={project}
            starts={starts}
            scale={scale}
            total={total}
            playhead={playhead}
            pick={pick}
            gestures={gestures}
            onSeek={seek}
            onRecognize={() => setDialog('review')}
            onPick={setPick}
            onOpen={onPreview}
            commit={commit}
            toast={toast}
          />
        </div>
        <Inspector
          project={saved}
          pick={pick}
          commit={commit}
          onPreview={onPreview}
          setPick={setPick}
        />
      </div>
    </div>
  );
}

function TimelineCanvas({
  project,
  starts,
  scale,
  total,
  playhead,
  pick,
  gestures,
  onRecognize,
  onSeek,
  onPick,
  onOpen,
  commit,
  toast,
}: {
  project: ProjectState;
  starts: Map<string, number>;
  scale: number;
  total: number;
  playhead: number;
  pick: TimelinePick;
  gestures: ReturnType<typeof useTimelineGestures>;
  onRecognize: () => void;
  onSeek: (event: PointerEvent) => void;
  onPick: (pick: TimelinePick) => void;
  onOpen: (card: Card) => void;
  commit: (recipe: Recipe) => void;
  toast: (message: string) => void;
}) {
  const sounds = project.sounds ?? [];
  const step = [1, 2, 5, 10, 15, 30].find(seconds => seconds * scale >= 56) ?? 60;
  const ticks = Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step);
  const lane = { project, starts, scale, pick };
  return (
    <div
      className="fo-timeline-content"
      style={{ width: total * scale + 24 }}
      onPointerDown={onSeek}
    >
      <div className="fo-ruler" aria-hidden="true">
        {ticks.map(tick => (
          <span key={tick} style={{ left: tick * scale }}>
            {tick}s
          </span>
        ))}
      </div>
      <span className="fo-playhead" style={{ left: playhead * scale + 12 }} aria-hidden="true" />
      <div className="fo-lane-name">{msg('画面', 'Image')}</div>
      <PictureLane
        {...lane}
        ghost={gestures.ghost}
        onGrab={gestures.grabShot}
        onPick={onPick}
        onOpen={onOpen}
      />
      <div className="fo-lane-name">{msg('原声', 'Original sound')}</div>
      <OwnSoundLane {...lane} />
      <div className="fo-lane-name">{msg('音效 · 跟着镜头', 'Shot effects')}</div>
      <SoundClipsLane
        {...lane}
        label={msg('音效轨', 'Effects track')}
        clips={sounds.filter(clip => clip.follow)}
        empty={msg(
          '跟着某个镜头画面走的声音（哈气、台词）放在这里',
          'Add dialogue and sound effects that move with their shots.',
        )}
        onGrab={gestures.grabSound}
        onPick={onPick}
      />
      <div className="fo-lane-name">{msg('音乐 · 按成片时间', 'Music')}</div>
      <SoundClipsLane
        {...lane}
        label={msg('音乐轨', 'Music track')}
        clips={sounds.filter(clip => !clip.follow)}
        music={filmMusicClips(project)}
        empty={msg(
          '把音频卡片连到成片卡片，或选中它点「设为背景音乐」',
          'Connect an audio card to the film or choose Use as background music.',
        )}
        onGrab={gestures.grabSound}
        onPick={onPick}
      />
      <SubtitleHeader
        onRecognize={onRecognize}
        project={project}
        playhead={playhead}
        commit={commit}
        toast={toast}
        onPick={onPick}
      />
      <SubtitleLane
        project={project}
        scale={scale}
        pick={pick}
        onGrab={gestures.grabSubtitle}
        onPick={onPick}
      />
    </div>
  );
}
