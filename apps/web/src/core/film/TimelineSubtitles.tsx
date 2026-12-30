import { msg } from '../../i18n';
import type { PointerEvent } from 'react';
import type { ProjectState, Subtitle } from '../../types';
import Icon from '../../ui/Icon';
import { followShot, placeSound, soundAt } from './sound-clips';
import { cleanSubtitle, draftSubtitles, newSubtitle } from './subtitles';
import type { OnPick, TimelinePick } from './TimelineLanes';
import type { Recipe } from './useTimelineGestures';

// The subtitle lane of the film timeline, and the settings of a picked subtitle.

export type GrabSubtitle = (event: PointerEvent, subtitle: Subtitle) => void;

export function SubtitleHeader({
  project,
  playhead,
  commit,
  toast,
  onRecognize,
  onPick,
}: {
  project: ProjectState;
  playhead: number;
  commit: (recipe: Recipe) => void;
  toast: (message: string) => void;
  onRecognize: () => void;
  onPick: OnPick;
}) {
  const fromLines = () => {
    const drafts = draftSubtitles(project);
    if (!drafts.length) return toast('镜头提示词里没找到台词（「说：「…」」这样写的才算）');
    commit(draft => {
      draft.subtitles = [...(draft.subtitles ?? []), ...drafts];
    });
    toast(`从台词生成了 ${drafts.length} 条字幕 · 时间是按提示词估的，听一遍再拖准`);
  };
  const add = () => {
    const subtitle = newSubtitle('新字幕', playhead, 2, project.sequence);
    commit(draft => {
      draft.subtitles = [...(draft.subtitles ?? []), subtitle];
    });
    onPick({ kind: 'subtitle', id: subtitle.id });
  };
  return (
    <div className="fo-lane-name fo-subtitle-head">
      {msg('字幕', 'Subtitles')}
      <button type="button" onPointerDown={event => event.stopPropagation()} onClick={fromLines}>
        从台词生成
      </button>
      <button
        type="button"
        title={msg(
          '选择音频片段，用豆包语音生成字幕',
          'Select audio to transcribe with Doubao Voice',
        )}
        aria-haspopup="dialog"
        onPointerDown={event => event.stopPropagation()}
        onClick={onRecognize}
      >
        {msg('识别台词', 'Transcribe speech')}
      </button>
      <button type="button" onPointerDown={event => event.stopPropagation()} onClick={add}>
        在播放头加一条
      </button>
    </div>
  );
}

export function SubtitleLane({
  project,
  scale,
  pick,
  onGrab,
  onPick,
}: {
  project: ProjectState;
  scale: number;
  pick: TimelinePick;
  onGrab: GrabSubtitle;
  onPick: OnPick;
}) {
  const subtitles = project.subtitles ?? [];
  return (
    <div className="fo-lane" aria-label="字幕轨">
      {!subtitles.length && (
        <span className="fo-lane-empty">点上面「从台词生成」，或把播放头放好再「加一条」</span>
      )}
      {subtitles.map(subtitle => (
        <button
          key={subtitle.id}
          type="button"
          className={`fo-sound-block is-subtitle${pick?.kind === 'subtitle' && pick.id === subtitle.id ? ' is-picked' : ''}`}
          style={{
            left: soundAt(subtitle, project.sequence) * scale,
            width: Math.max(4, subtitle.length * scale),
          }}
          title={subtitle.text}
          onPointerDown={event => onGrab(event, subtitle)}
          onClick={() => onPick({ kind: 'subtitle', id: subtitle.id })}
        >
          {subtitle.text}
        </button>
      ))}
    </div>
  );
}

export function SubtitleInspector({
  project,
  id,
  commit,
  onRemoved,
}: {
  project: ProjectState;
  id: string;
  commit: (recipe: Recipe) => void;
  onRemoved: () => void;
}) {
  const subtitle = project.subtitles?.find(item => item.id === id);
  if (!subtitle) return null;
  const follows = subtitle.follow
    ? project.sequence.findIndex(shot => shot.id === subtitle.follow!.shotId) + 1
    : 0;
  const change = (make: (draft: ProjectState) => Subtitle) =>
    commit(draft => {
      const index = draft.subtitles!.findIndex(item => item.id === id);
      draft.subtitles![index] = cleanSubtitle(make(draft));
    });
  const round = (value: number) => Math.round(value * 100) / 100;
  return (
    <div className="fo-inspector" aria-label="字幕设置">
      <strong>{msg('字幕', 'Subtitles')}</strong>
      <textarea
        className="fo-subtitle-text"
        rows={2}
        value={subtitle.text}
        aria-label="字幕文字"
        onChange={event => change(() => ({ ...subtitle, text: event.target.value }))}
      />
      <label className="fo-inspector-field">
        <span>成片第几秒</span>
        <input
          type="number"
          min={0}
          step={0.1}
          value={round(soundAt(subtitle, project.sequence))}
          onChange={event =>
            change(draft => placeSound(subtitle, Number(event.target.value), draft.sequence))
          }
        />
      </label>
      <label className="fo-inspector-field">
        <span>显示几秒</span>
        <input
          type="number"
          min={0.3}
          step={0.1}
          value={round(subtitle.length)}
          onChange={event => change(() => ({ ...subtitle, length: Number(event.target.value) }))}
        />
      </label>
      <label className="fo-inspector-check" title="镜头被裁剪或挪动时，字幕跟着画面一起走">
        <input
          type="checkbox"
          checked={follows > 0}
          onChange={event =>
            change(draft => followShot(subtitle, event.target.checked, draft.sequence))
          }
        />
        {follows > 0 ? `跟随镜头 ${follows}` : '跟随所在镜头'}
      </label>
      <button
        type="button"
        aria-label="删除这条字幕"
        onClick={() => {
          commit(draft => void (draft.subtitles = draft.subtitles?.filter(item => item.id !== id)));
          onRemoved();
        }}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}
