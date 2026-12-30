import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Note, Workflow } from '../../types';
import { SCRIPT_SHOT_MAX, scriptProgress, scriptShots } from './notes';
import Icon from '../../ui/Icon';
import { DENSITIES, densityLabel, type Density } from '../storyboard/breakdown-ai';
import './CanvasNote.css';

const shotStatus = {
  queued: '等待',
  running: '生成中',
  paused: '待处理',
  failed: '失败',
  succeeded: '完成',
  cancelled: '已取消',
} as const;

type Props = {
  note: Note;
  zoom: number;
  selected: boolean;
  /** A card made from this script is selected. */
  linked: boolean;
  /** The project's shot plan; it may belong to another script. */
  workflow?: Workflow;
  /** A generation is running somewhere in the project. */
  busy: boolean;
  /** How many canvas cards were made from this script. */
  results: number;
  onSelect: (id: string) => void;
  /** `record` false keeps the change out of the undo history. */
  onChange: (
    id: string,
    patch: Partial<Pick<Note, 'title' | 'text' | 'kind'>>,
    record?: boolean,
  ) => boolean;
  onMove: (id: string, x: number, y: number) => void;
  onRemove: (id: string) => void;
  onUsePrompt: (text: string) => void;
  onPlan: (id: string, withVideo: boolean) => void;
  /** AI 拆分镜: has the AI read the note as a script and break it into shots. */
  onBreakdown: (id: string, density: Density) => void;
  /** The AI is reading this note now. */
  breakingDown: boolean;
  onStart: () => void;
  onPause: () => void;
  onSelectCard: (id: string) => void;
};

/** A text or script note on the canvas. Dragged by its header; the body is always editable. */
export function CanvasNote(props: Props) {
  const { note, zoom, selected, workflow } = props;
  const [offset, setOffset] = useState<{ dx: number; dy: number } | null>(null);
  const drag = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  // One undo step per stretch of typing: only the first change after focusing is recorded.
  const typed = useRef(false);
  const type = (patch: Partial<Pick<Note, 'title' | 'text'>>) => {
    if (props.onChange(note.id, patch, !typed.current)) typed.current = true;
  };
  const script = note.kind === 'script';
  const shots = script ? scriptShots(note.text) : [];
  const progress = script ? scriptProgress(note.id, workflow) : undefined;
  // Editing the script after planning leaves the plan describing the old lines.
  const stale =
    Boolean(progress) &&
    workflow?.steps
      .filter(step => step.mode === 'image')
      .map(step => step.prompt)
      .join('\n') !== shots.join('\n');
  const planned = Boolean(progress) && !stale;
  const running = planned && workflow?.status === 'running';
  const done = progress?.filter(shot => shot.status === 'succeeded').length ?? 0;

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as Element).closest('input,button')) return;
    drag.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    setOffset({ dx: (event.clientX - start.x) / zoom, dy: (event.clientY - start.y) / zoom });
  }
  function endDrag(event: ReactPointerEvent<HTMLElement>, commit: boolean) {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    drag.current = null;
    // Read the pointer, not the offset state: a fast drag can end before the last frame renders.
    const dx = (event.clientX - start.x) / zoom;
    const dy = (event.clientY - start.y) / zoom;
    if (commit && Math.abs(dx) + Math.abs(dy) > 1) props.onMove(note.id, note.x + dx, note.y + dy);
    setOffset(null);
  }

  return (
    <article
      data-note={note.id}
      className={`fo-note is-${note.kind}${selected ? ' is-selected' : ''}${props.linked ? ' is-linked' : ''}${offset ? ' is-dragging' : ''}`}
      style={{ left: offset?.dx ?? 0, top: offset?.dy ?? 0 }}
      onPointerDownCapture={() => props.onSelect(note.id)}
    >
      <header
        className="fo-note-top"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={event => endDrag(event, true)}
        onPointerCancel={event => endDrag(event, false)}
      >
        <Icon name={script ? 'list' : 'text'} />
        <input
          value={note.title}
          aria-label={script ? t('脚本名称') : t('文本名称')}
          maxLength={40}
          // Only as wide as the name, so the rest of the header stays free for dragging.
          style={{ width: `calc(${Math.max(3, note.title.length)}em + 12px)` }}
          onFocus={() => (typed.current = false)}
          onChange={event => type({ title: event.target.value })}
        />
        <span>
          {script
            ? msg(
                `${shots.length} 个镜头`,
                `${shots.length} ${shots.length === 1 ? 'shot' : 'shots'}`,
              )
            : t('文本')}
        </span>
      </header>
      <textarea
        value={note.text}
        aria-label={script ? t('脚本内容，每行一个镜头') : t('文本内容')}
        rows={Math.min(14, Math.max(4, note.text.split('\n').length + 1))}
        placeholder={
          script
            ? t(
                '每一行，描述一个镜头\n清晨，森林里一位探险者走向光线\n镜头拉近，树叶上的露水缓缓滑落',
              )
            : t('写下剧本、文案或备忘')
        }
        disabled={running}
        onFocus={() => (typed.current = false)}
        onChange={event => type({ text: event.target.value })}
      />
      {progress && (
        <ol className="fo-note-shots" aria-label={t('镜头进度')}>
          {progress.map((shot, index) => (
            <li key={index} data-status={shot.status}>
              <button
                type="button"
                title={msg(
                  `镜头 ${index + 1} · ${t(shotStatus[shot.status])}`,
                  `Shot ${index + 1} · ${t(shotStatus[shot.status])}`,
                )}
                aria-label={msg(
                  `镜头 ${index + 1}，${t(shotStatus[shot.status])}`,
                  `Shot ${index + 1}, ${t(shotStatus[shot.status])}`,
                )}
                disabled={!shot.cardId}
                onClick={() => shot.cardId && props.onSelectCard(shot.cardId)}
              >
                {index + 1}
              </button>
            </li>
          ))}
          <li className="fo-note-count">
            {done} / {progress.length}
          </li>
        </ol>
      )}
      {selected && (
        <NoteActions
          {...props}
          shots={shots.length}
          planned={planned}
          replan={Boolean(progress)}
          running={Boolean(running)}
        />
      )}
      {selected && script && shots.length > SCRIPT_SHOT_MAX && (
        <p className="fo-note-hint">
          {msg(
            `一次最多编排 ${SCRIPT_SHOT_MAX} 个镜头，请拆成两份脚本。`,
            `Split this script into two. A script supports up to ${SCRIPT_SHOT_MAX} shots.`,
          )}
        </p>
      )}
      {selected && script && !planned && props.results > 0 && (
        <p className="fo-note-hint">
          {msg(
            `画布上有 ${props.results} 个素材来自这份脚本，已高亮。`,
            `Highlighted assets from this script: ${props.results}`,
          )}
        </p>
      )}
    </article>
  );
}

/** What the selected note can do: plan and run a script, or reuse a text. */
function NoteActions(
  props: Props & { shots: number; planned: boolean; running: boolean; replan: boolean },
) {
  const { note, workflow, busy, shots, planned, running } = props;
  const [withVideo, setWithVideo] = useState(false);
  const script = note.kind === 'script';
  return (
    <footer className="fo-note-actions">
      {script ? (
        running ? (
          <button type="button" className="fo-note-primary" onClick={props.onPause}>
            {t('暂停')}
          </button>
        ) : planned && workflow?.status !== 'completed' ? (
          <button type="button" className="fo-note-primary" disabled={busy} onClick={props.onStart}>
            {t('开始生成')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="fo-note-primary"
              disabled={busy || !shots || shots > SCRIPT_SHOT_MAX}
              onClick={() => props.onPlan(note.id, withVideo)}
            >
              {props.replan ? t('重新编排') : t('编排分镜')}
            </button>
            <label>
              <input
                type="checkbox"
                checked={withVideo}
                onChange={event => setWithVideo(event.target.checked)}
              />
              {t('接着生成视频')}
            </label>
          </>
        )
      ) : (
        <>
          <button
            type="button"
            className="fo-note-primary"
            disabled={!note.text.trim()}
            onClick={() => props.onUsePrompt(note.text.trim())}
          >
            {t('用作提示词')}
          </button>
          <button
            type="button"
            disabled={!note.text.trim()}
            title={t('每一行变成一个镜头')}
            onClick={() => props.onChange(note.id, { kind: 'script' })}
          >
            {t('转成脚本')}
          </button>
        </>
      )}
      <BreakdownButton {...props} running={running} />
      <button
        type="button"
        className="fo-note-remove"
        aria-label={script ? t('删除脚本') : t('删除文本')}
        title={t('删除')}
        onClick={() => props.onRemove(note.id)}
      >
        <Icon name="trash" />
      </button>
    </footer>
  );
}

const DENSITY_KEY = 'frameout-breakdown-density';
function savedDensity(): Density {
  try {
    const value = localStorage.getItem(DENSITY_KEY);
    return DENSITIES.includes(value as Density) ? (value as Density) : 'normal';
  } catch {
    return 'normal';
  }
}

/** AI 拆成镜头, with how finely to cut; the choice is remembered for the next script. */
function BreakdownButton(props: Props & { running: boolean }) {
  const { note } = props;
  const [density, setDensity] = useState(savedDensity);
  return (
    <span className="fo-note-breakdown">
      <button
        type="button"
        disabled={props.breakingDown || !note.text.trim() || props.running}
        title={t('AI 读剧本，拆成一个个镜头，认出世界观里的人物')}
        onClick={() => props.onBreakdown(note.id, density)}
      >
        {props.breakingDown ? t('正在拆…') : t('AI 拆成镜头')}
      </button>
      <select
        aria-label={msg('镜头多少', 'How many shots')}
        value={density}
        onChange={event => {
          const value = event.target.value as Density;
          setDensity(value);
          try {
            localStorage.setItem(DENSITY_KEY, value);
          } catch {
            /* Remembered for this note only. */
          }
        }}
      >
        {DENSITIES.map(item => (
          <option key={item} value={item}>
            {densityLabel(item)}
          </option>
        ))}
      </select>
    </span>
  );
}
