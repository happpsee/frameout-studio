import { useRef, useState, type PointerEvent } from 'react';
import type { ProjectState, Shot, SoundClip, Subtitle } from '../../types';
import { moveShot, trimShot } from './film-commands';
import { placeSound, shotStarts, soundAt } from './sound-clips';
import { snapTime } from './timeline-snap';
import { dragSoundClip, dropIndex, snapTargets, trimShotEdge } from './timeline-edit';
import type { TimelinePick } from './TimelineLanes';

/** A change to the project, as `update` takes it. */
export type Recipe = (draft: ProjectState) => void;
/** Within this many pixels of a sound block's edge, a drag trims instead of moving. */
const EDGE = 8;
/** A press that moves less than this is a click, not a drag. */
const SLOP = 3;

/**
 * Dragging on the timeline. While a drag is on, the change is only shown (`preview`); letting
 * go commits it as one undo step, so undo returns to before the drag, not to its last frame.
 */
export function useTimelineGestures({
  project,
  scale,
  playhead,
  snap,
  commit,
  onPick,
}: {
  project: ProjectState;
  scale: number;
  playhead: number;
  snap: boolean;
  commit: (recipe: Recipe) => void;
  onPick: (pick: TimelinePick) => void;
}) {
  const [preview, setPreview] = useState<Recipe | null>(null);
  const [ghost, setGhost] = useState<{ id: string; dx: number } | null>(null);
  const live = useRef({ project, scale, playhead, snap });
  live.current = { project, scale, playhead, snap };

  /** Follows the pointer until it is let go; `move` gets the pixels moved, `end` whether it moved. */
  function track(
    event: PointerEvent,
    move: (dx: number) => void,
    end: (dx: number, moved: boolean) => void,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const x = event.clientX;
    let moved = false;
    const onMove = (next: globalThis.PointerEvent) => {
      const dx = next.clientX - x;
      if (!moved && Math.abs(dx) < SLOP) return;
      moved = true;
      move(dx);
    };
    const onUp = (next: globalThis.PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setPreview(null);
      setGhost(null);
      end(next.clientX - x, moved);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  const snapping = () => {
    const { project: now, scale: pixels, playhead: head, snap: enabled } = live.current;
    return { pixelsPerSecond: pixels, enabled, targets: snapTargets(now, head) };
  };

  function grabShot(event: PointerEvent, shot: Shot, part: 'move' | 'start' | 'end') {
    onPick({ kind: 'shot', id: shot.id });
    const start = shotStarts(project.sequence).get(shot.id) ?? 0;
    const card = project.cards.find(item => item.id === shot.cardId);
    const trim = (dx: number): Recipe => {
      // Other shots' edges, not this one's own, are what a trimmed edge snaps to.
      const targets = snapping();
      const edges = {
        ...targets,
        targets: targets.targets.filter(t => t !== start + shot.duration),
      };
      const next = trimShotEdge(
        shot,
        start,
        card,
        part === 'start' ? 'start' : 'end',
        dx / scale,
        edges,
      );
      return draft => trimShot(draft, { id: shot.id, ...next });
    };
    track(
      event,
      dx => (part === 'move' ? setGhost({ id: shot.id, dx }) : setPreview(() => trim(dx))),
      (dx, moved) => {
        if (!moved) return;
        if (part !== 'move') return commit(trim(dx));
        const index = dropIndex(project.sequence, shot.id, start + shot.duration / 2 + dx / scale);
        commit(draft => moveShot(draft, { id: shot.id, index }));
      },
    );
  }

  function grabSound(event: PointerEvent, clip: SoundClip) {
    onPick({ kind: 'sound', id: clip.id });
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const kind =
      event.clientX - box.left < EDGE ? 'start' : box.right - event.clientX < EDGE ? 'end' : 'move';
    const drag = (dx: number): Recipe => {
      const next = dragSoundClip(clip, kind, dx / scale, project, snapping());
      return draft => {
        const index = draft.sounds?.findIndex(item => item.id === clip.id) ?? -1;
        if (index >= 0) draft.sounds![index] = next;
      };
    };
    track(
      event,
      dx => setPreview(() => drag(dx)),
      (dx, moved) => {
        if (moved) commit(drag(dx));
      },
    );
  }

  function grabSubtitle(event: PointerEvent, subtitle: Subtitle) {
    onPick({ kind: 'subtitle', id: subtitle.id });
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const kind =
      event.clientX - box.left < EDGE ? 'start' : box.right - event.clientX < EDGE ? 'end' : 'move';
    const at = soundAt(subtitle, project.sequence);
    const drag = (dx: number): Recipe => {
      const snap = snapping();
      const delta = dx / scale;
      let start = at;
      let length = subtitle.length;
      if (kind === 'move') start = snapTime(at + delta, snap.targets, snap);
      else if (kind === 'start') {
        start = Math.min(snapTime(at + delta, snap.targets, snap), at + length - 0.3);
        length = at + length - start;
      } else length = Math.max(0.3, snapTime(at + length + delta, snap.targets, snap) - at);
      return draft => {
        const index = draft.subtitles?.findIndex(item => item.id === subtitle.id) ?? -1;
        if (index >= 0)
          draft.subtitles![index] = placeSound(
            { ...subtitle, length },
            Math.max(0, start),
            draft.sequence,
          );
      };
    };
    track(
      event,
      dx => setPreview(() => drag(dx)),
      (dx, moved) => {
        if (moved) commit(drag(dx));
      },
    );
  }

  return { preview, ghost, grabShot, grabSound, grabSubtitle };
}
