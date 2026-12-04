import { msg, useLocale } from '../../i18n';
import { editorText as t, shotCount } from '../editor-text';
import { memo, useState } from 'react';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { CardMedia } from '../canvas/CardMedia';
import Icon from '../../ui/Icon';
import Select from '../../ui/Select';
import SoundLane from './SoundLane';

export const timeLabel = (seconds: number) =>
  `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0')}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, '0')}`;
export default memo(function Sequence({
  project,
  update,
  onPreview,
  collapsed = false,
  onToggle,
}: {
  project: ProjectState;
  update: UpdateProject;
  onPreview: (card: Card) => void;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  useLocale();
  const durations = Array.from({ length: 15 }, (_, i) => ({
    value: String(i + 1),
    label: msg(`${i + 1} 秒`, `${i + 1} s`),
  }));
  const [dragged, setDragged] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  function reorder(fromId: string, toId: string) {
    if (fromId === toId) return;
    update(draft => {
      const from = draft.sequence.findIndex(s => s.id === fromId);
      const to = draft.sequence.findIndex(s => s.id === toId);
      if (from < 0 || to < 0) return;
      const [shot] = draft.sequence.splice(from, 1);
      draft.sequence.splice(to, 0, shot);
    });
  }
  return (
    <section className={`fo-timeline${collapsed ? ' is-collapsed' : ''}`} aria-label={t('成片')}>
      <div className="fo-timeline-label">
        {onToggle ? (
          <button
            type="button"
            className="fo-timeline-toggle"
            aria-label={collapsed ? t('展开成片') : t('收起成片')}
            aria-expanded={!collapsed}
            aria-controls="fo-timeline-track"
            onClick={onToggle}
          >
            <Icon name="chevron-down" />
            <strong>{t('成片')}</strong>
          </button>
        ) : (
          <div>
            <span className="fo-eyebrow">{t('按顺序播放')}</span>
            <strong>{t('成片')}</strong>
          </div>
        )}
        <span className="fo-sequence-summary">
          {shotCount(project.sequence.length)} ·{' '}
          {timeLabel(project.sequence.reduce((sum, s) => sum + s.duration, 0))}
        </span>
        <span className="fo-timeline-hint">{t('拖动排序 · 调整秒数')}</span>
      </div>
      <div className="fo-timeline-track" id="fo-timeline-track" hidden={collapsed}>
        {!project.sequence.length && (
          <div className="fo-sequence-empty">
            <span className="fo-empty-film">
              <Icon name="film" />
            </span>
            <span>
              {t('把喜欢的镜头，放到这里。')}
              <small>{t('选中素材，点击「加入成片」')}</small>
            </span>
            <span className="fo-sequence-arrow">↗</span>
          </div>
        )}
        <div className="fo-sequence-list">
          {project.sequence.map((shot, index) => {
            const card = project.cards.find(c => c.id === shot.cardId);
            if (!card) return null;
            const currentDuration = String(shot.duration);
            const durationOptions = durations.some(option => option.value === currentDuration)
              ? durations
              : [
                  {
                    value: currentDuration,
                    label: msg(
                      `${Math.round(shot.duration * 100) / 100} 秒`,
                      `${Math.round(shot.duration * 100) / 100} s`,
                    ),
                  },
                  ...durations,
                ];
            return (
              <div
                key={shot.id}
                className={`fo-seq-item${dragged === shot.id ? ' is-dragging' : ''}${target === shot.id ? ' is-drop-target' : ''}`}
                data-sequence-id={shot.id}
                draggable
                onDragStart={e => {
                  if ((e.target as Element).closest('button,input,[role="combobox"]')) {
                    e.preventDefault();
                    return;
                  }
                  setDragged(shot.id);
                  e.dataTransfer.setData('text/plain', shot.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  setDragged(null);
                  setTarget(null);
                }}
                onDragOver={e => {
                  if (dragged) {
                    e.preventDefault();
                    setTarget(shot.id);
                  }
                }}
                onDragLeave={e => {
                  if (
                    !(e.relatedTarget instanceof Node) ||
                    !e.currentTarget.contains(e.relatedTarget)
                  )
                    setTarget(null);
                }}
                onDrop={e => {
                  e.preventDefault();
                  if (dragged) reorder(dragged, shot.id);
                  setDragged(null);
                  setTarget(null);
                }}
              >
                <span className="fo-seq-number">{String(index + 1).padStart(2, '0')}</span>
                <button
                  type="button"
                  className="fo-seq-thumb"
                  aria-label={msg(`查看镜头：${card.name}`, `View shot: ${card.name}`)}
                  onClick={() => onPreview(card)}
                >
                  <CardMedia card={card} />
                </button>
                <div className="fo-seq-detail">
                  <span>{card.name}</span>
                  <div className="fo-duration-label">
                    <Select
                      className="fo-duration-select"
                      value={currentDuration}
                      onChange={value =>
                        update(draft => {
                          const item = draft.sequence.find(s => s.id === shot.id);
                          if (item) item.duration = Number(value);
                        })
                      }
                      options={durationOptions}
                      label={msg(`${card.name}的播放时长`, `Playback duration of ${card.name}`)}
                    />
                  </div>
                </div>
                <div className="fo-seq-actions">
                  <button
                    type="button"
                    className="fo-tiny-button"
                    aria-label={t('镜头前移')}
                    title={t('镜头前移')}
                    disabled={!index}
                    onClick={() => reorder(shot.id, project.sequence[index - 1].id)}
                  >
                    <Icon name="chevron-left" />
                  </button>
                  <button
                    type="button"
                    className="fo-tiny-button"
                    aria-label={t('镜头后移')}
                    title={t('镜头后移')}
                    disabled={index === project.sequence.length - 1}
                    onClick={() => reorder(shot.id, project.sequence[index + 1].id)}
                  >
                    <Icon name="chevron-right" />
                  </button>
                  <button
                    type="button"
                    className="fo-tiny-button"
                    aria-label={t('从成片移除')}
                    title={t('从成片移除')}
                    onClick={() =>
                      update(draft => {
                        draft.sequence = draft.sequence.filter(s => s.id !== shot.id);
                      })
                    }
                  >
                    <Icon name="x" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {project.sequence.length > 0 && <SoundLane project={project} update={update} />}
      </div>
    </section>
  );
});
