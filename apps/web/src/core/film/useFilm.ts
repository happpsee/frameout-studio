import { displayProjectTitle } from '../project/project';
import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { useCallback, useState, type RefObject } from 'react';
import type { Card, ProjectState, SoundClip, UpdateProject } from '../../types';
import { pending } from '../canvas/CanvasCard';
import { clamp } from '../canvas/canvas-camera';
import { uid } from '../project/project';
import type { PreviewItem } from './PreviewDialog';
import { filmPlan, playbackTime } from './film-plan';
import type { PlacedSubtitle } from './subtitle-style';

function clipDuration(card: Card) {
  const duration = card.duration;
  return card.kind !== 'image' &&
    typeof duration === 'number' &&
    Number.isFinite(duration) &&
    duration > 0
    ? duration
    : 4;
}
/** The film: which shots are in it, and opening its preview and export. */
export function useFilm({
  project,
  projectRef,
  update,
  toast,
}: {
  project: ProjectState;
  projectRef: RefObject<ProjectState>;
  update: UpdateProject;
  toast: (message: string) => void;
}) {
  const [timelineOpen, setTimelineOpen] = useState(() => project.sequence.length > 0);
  const [preview, setPreview] = useState<{
    items: PreviewItem[];
    title: string;
    start: number;
    sounds: { clip: SoundClip; card: Card }[];
    subtitles: PlacedSubtitle[];
  } | null>(null);
  const [exporting, setExporting] = useState<{
    items: PreviewItem[];
    skipped: number;
    sounds: { clip: SoundClip; card: Card }[];
    subtitles: PlacedSubtitle[];
  } | null>(null);

  const toggleTimeline = useCallback(() => setTimelineOpen(value => !value), []);
  const addToSequence = useCallback(
    // Several ids are added in order as one undo step; unfinished media is skipped.
    (ids: string | string[]) => {
      const cards = [ids].flat().flatMap(id => {
        const card = projectRef.current.cards.find(c => c.id === id);
        return card && !card.missingMedia && !pending(card) ? [card] : [];
      });
      // A sound has no picture: it goes on the sound track, not in the row of shots.
      if (cards.some(card => card.kind === 'audio')) {
        toast(
          msg(
            '音频不能当镜头。请选择「设为背景音乐」或「加入音轨」。',
            'Audio can’t be a shot. Choose Use as background music or Add to track.',
          ),
        );
        return;
      }
      if (!cards.length) return;
      update(draft => {
        for (const card of cards)
          draft.sequence.push({
            id: uid(),
            cardId: card.id,
            duration: clamp(clipDuration(card), 1, 15),
          });
      });
      setTimelineOpen(true);
      toast(
        cards.length > 1
          ? msg(
              `已加入成片 ${cards.length} 个镜头 · 在下方拖动调整顺序`,
              `Added ${cards.length} shots. Drag them in the timeline to reorder.`,
            )
          : t('已加入成片 · 在下方拖动调整顺序'),
      );
    },
    [projectRef, update, toast],
  );
  function openExport() {
    const plan = filmPlan(project);
    if (!plan.shots.length) {
      toast(msg('成片里还没有可导出的镜头', 'There are no shots ready to export.'));
      return;
    }
    setExporting({
      items: plan.shots,
      skipped: plan.skipped,
      sounds: plan.sounds,
      subtitles: plan.subtitles,
    });
  }
  /** Plays one card, or the film from second `start`. */
  function openPreview(card?: Card, start = 0) {
    if (card && (card.missingMedia || pending(card))) {
      toast(t('该素材尚未完成或需要重新导入'));
      return;
    }
    const plan = card
      ? {
          shots: [
            { card, duration: clipDuration(card), from: 0, volume: 1, fadeIn: 0, fadeOut: 0 },
          ],
          sounds: [],
          subtitles: [],
        }
      : filmPlan(project);
    if (!plan.shots.length) {
      toast(
        msg(
          '先选择素材并加入成片，再开始预览',
          'Select an asset and add it to the film to start the preview.',
        ),
      );
      return;
    }
    setPreview({
      items: plan.shots,
      title: card?.name ?? displayProjectTitle(project.title),
      sounds: plan.sounds,
      subtitles: plan.subtitles,
      start: card ? start : playbackTime(project.sequence, plan.shots, start),
    });
  }
  function updateDuration(card: Card, duration: number) {
    const current = projectRef.current.cards.find(item => item.id === card.id);
    if (!current || current.src !== card.src || current.duration === duration) return;
    update(draft => {
      const target = draft.cards.find(item => item.id === card.id);
      if (target) target.duration = duration;
    }, false);
  }
  const closePreview = useCallback(() => setPreview(null), []);
  const closeExport = useCallback(() => setExporting(null), []);
  return {
    timelineOpen,
    toggleTimeline,
    preview,
    closePreview,
    exporting,
    closeExport,
    addToSequence,
    openExport,
    openPreview,
    updateDuration,
  };
}
