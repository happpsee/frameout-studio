// The road from a script to a finished film, as the assistant shows it: each step, how far it
// has got, and the one to do now. Read from the project itself, so work done by hand counts too.
import { msg } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { linesWithoutSubtitles } from '../storyboard/shot-subtitles';
import { linesToDub } from '../voice/line-dub';
import { castMembers } from '../world/cast';
import type { WorldLibrary } from '../world/world-library';

export type StepKey = 'script' | 'shots' | 'cast' | 'pictures' | 'videos' | 'film' | 'lines';
export type AssistantStep = {
  key: StepKey;
  label: string;
  /** How many of `total` are done; a total of 0 shows no count. */
  done: number;
  total: number;
  state: 'done' | 'now' | 'later';
};

const GONE = ['failed', 'rejected', 'cancelled'];
const WORKING = ['queued', 'running'];
const hasPicture = (card: Card) =>
  card.kind === 'image' && card.label !== DRAFT_LABEL && Boolean(card.src);

/** The steps of this project; `skipped` are ones the user chose to leave, counted as done. */
export function assistantSteps(
  project: ProjectState,
  library: WorldLibrary | null,
  skipped: StepKey[] = [],
): AssistantStep[] {
  const scripts = (project.notes ?? []).filter(note => note.kind === 'script' && note.text.trim());
  const shots = project.cards.filter(card => card.storyboard);
  const videoOf = new Map(
    project.cards
      .filter(
        card => card.kind === 'video' && card.sourceId && !GONE.includes(card.job?.status ?? ''),
      )
      .map(card => [card.sourceId!, card]),
  );
  const filmed = new Set(project.sequence.map(item => item.cardId));
  const videos = shots.flatMap(shot => videoOf.get(shot.id) ?? []);
  const cast = library ? castMembers(project.world, library) : [];
  const lines = project.sequence.length
    ? linesWithoutSubtitles(project).length + linesToDub(project).length
    : 1;
  const steps: Omit<AssistantStep, 'state'>[] = [
    { key: 'script', label: msg('剧本', 'Script'), done: scripts.length ? 1 : 0, total: 0 },
    { key: 'shots', label: msg('拆成镜头', 'Shots'), done: shots.length ? 1 : 0, total: 0 },
    ...(project.world
      ? [
          {
            key: 'cast' as const,
            label: msg('人物和场景的设定图', 'Cast sheets'),
            done: cast.filter(member => member.look.images.length).length,
            total: cast.length,
          },
        ]
      : []),
    {
      key: 'pictures',
      label: msg('分镜图', 'Frames'),
      done: shots.filter(hasPicture).length,
      total: shots.length,
    },
    {
      key: 'videos',
      label: msg('镜头视频', 'Shot videos'),
      done: videos.filter(card => card.src && !WORKING.includes(card.job?.status ?? '')).length,
      total: shots.length,
    },
    {
      key: 'film',
      label: msg('放进成片', 'Into the film'),
      done: videos.filter(card => filmed.has(card.id)).length,
      total: videos.length,
    },
    {
      key: 'lines',
      label: msg('字幕和配音', 'Subtitles and voices'),
      done: lines ? 0 : 1,
      total: 0,
    },
  ];
  let now = false;
  return steps.map(step => {
    // Counted steps are done when all are; a cast of no one has nothing to draw.
    const finished =
      skipped.includes(step.key) ||
      (step.key === 'cast' || step.total ? step.done >= step.total : step.done > 0);
    if (finished && !now) return { ...step, state: 'done' };
    if (now) return { ...step, state: 'later' };
    now = true;
    return { ...step, state: 'now' };
  });
}
