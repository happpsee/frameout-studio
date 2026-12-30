import { msg } from '../../i18n';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { freeSpot, STEP_X } from './canvas-layout';
import { MIN_TRIM } from './trim-range';
import { filmPosition } from './film-node';
import { filmPlan } from '../film/film-plan';
import { loadExportPreferences, SIZES } from '../film/export-preferences';
import { timeLabel } from '../film/time-label';

type Deps = {
  project: ProjectState;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
  update: UpdateProject;
};

/**
 * Makes an audio card from a video's sound: beside the video, with a line back to it.
 * Resolves to the new card's id.
 */
export async function extractAudioCard(video: Card, { project, importFiles, update }: Deps) {
  if (video.kind !== 'video' || video.missingMedia)
    throw new Error(msg('只能从视频卡片提取音频', 'Select a video to extract its audio.'));
  // Loaded on demand: the media library is large and most sessions never need it.
  const { extractAudio } = await import('./clip-media');
  const file = await extractAudio(video);
  return placeDerived(video, file, '提取的音频', { project, importFiles, update });
}

/**
 * Cuts seconds `start` to `end` out of a video as a new video card beside it, with a line back
 * to the video. The video itself is left as it is. Resolves to the new card's id.
 */
export async function trimVideoCard(
  video: Card,
  { start, end }: { start: number; end: number },
  deps: Deps,
) {
  if (video.kind !== 'video' || video.missingMedia) throw new Error('只能剪视频卡片');
  const length = video.duration || Infinity;
  // Fractional positions such as 4.9 to 5 can differ from a tenth by a rounding error.
  if (
    !Number.isFinite(end) ||
    !(start >= 0) ||
    end - start < MIN_TRIM - 1e-9 ||
    end > length + 0.01
  )
    throw new Error('剪辑范围需在视频之内，且至少 0.1 秒');
  const { trimVideo } = await import('./clip-media');
  return placeDerived(video, await trimVideo(video, start, end), '剪辑片段', deps);
}

/** Puts a file made from `source` beside it as a new card, with a line back to the source. */
async function placeDerived(
  source: Card,
  file: File,
  label: string,
  { project, importFiles, update }: Deps,
) {
  const spot = freeSpot(project.cards, { x: source.x + STEP_X, y: source.y });
  const [id] = await importFiles([file], spot);
  if (!id) throw new Error(msg(`${label}没有做出来`, 'Could not add the new media card.'));
  // Part of the import, so undoing once takes the whole card away.
  update(draft => {
    const card = draft.cards.find(item => item.id === id);
    if (card) Object.assign(card, { sourceId: source.id, label });
  }, false);
  return id;
}

/**
 * Renders the film as it is now and puts it on the canvas as a video card beside the film card,
 * so it can be cut, have frames taken from it, or be used again. Resolves to the new card's id.
 */
export async function filmToCard({ project, importFiles, update }: Deps) {
  const { shots, sounds, subtitles } = filmPlan(project);
  if (!shots.length) throw new Error('成片里还没有可放回画布的镜头');
  const { ratio, quality } = loadExportPreferences();
  const { exportSequence } = await import('../film/export-video');
  const { blob } = await exportSequence(shots, { ...SIZES[ratio][quality], sounds, subtitles });
  const length = shots.reduce((sum, shot) => sum + shot.duration, 0);
  const file = new File([blob], `${project.title} · 成片 ${timeLabel(length)}.mp4`, {
    type: 'video/mp4',
  });
  const film = filmPosition(project);
  const [id] = await importFiles(
    [file],
    freeSpot(project.cards, { x: film.x + STEP_X, y: film.y }),
  );
  if (!id) throw new Error('成片没有放回画布');
  update(draft => {
    const card = draft.cards.find(item => item.id === id);
    if (card) card.label = '成片';
  }, false);
  return id;
}
