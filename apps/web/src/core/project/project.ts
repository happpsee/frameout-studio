import { readPendingGrid } from '../storyboard/pending-grid';
import { frameLine, readShotLine } from '../storyboard/input-versions';
import { editorText as t } from '../editor-text';
import { restoreDirector } from '../director/session';
import type {
  AIConfig,
  Card,
  ProjectCheckpoint,
  ProjectState,
  WorkspaceSnapshot,
} from '../../types';
import { restoreWorkflow } from '../generation/workflow';
import { normalizeConsistency, validRole } from '../generation/consistency';
import { restoreNotes } from '../canvas/notes';
import { clamp, emptyCanvasCamera, MAX_ZOOM, MIN_ZOOM } from '../canvas/canvas-camera';
import { randomId } from './random-id';
import { restoreSounds } from '../film/sound-clips';
import { MIN_SHOT } from '../film/film-commands';
import { restoreMusic } from '../film/music';
import { restoreSubtitles } from '../film/subtitles';
import { restoreVoices } from '../voice/voices';
import { cleanProduction, cleanVersions } from '../production/book';
import { cleanProjectWorld } from '../world/cast';
import { cleanStoryboard } from '../storyboard/shot-cards';
import { readReviews } from '../film/reviews';
import { collectUsage, readUsage } from '../generation/usage-history';

const legacySampleSources = new Set([
  '/assets/forest-astronaut.png',
  '/assets/still-ocean.webp',
  '/assets/still-city.webp',
]);
export const placeholder = (text: string) =>
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#252c20"/><text x="320" y="185" fill="#b5c69e" text-anchor="middle" font-family="sans-serif" font-size="22">${text}</text></svg>`,
  );
export const MISSING_MEDIA = placeholder('素材暂不可用');
export const PENDING_MEDIA = placeholder('视频生成任务');
export const uid = () => 'f-' + randomId();
export const DEFAULT_PROJECT_TITLE = '未命名项目';
export const displayProjectTitle = (title: string) =>
  title === DEFAULT_PROJECT_TITLE ? t(DEFAULT_PROJECT_TITLE) : title;
export const PROJECT_TITLE_MAX = 40;
/** Label on cards added from a landing example; they are kept, unlike old auto-inserted samples. */
export const EXAMPLE_LABEL = '示例素材';
/** Trims and shortens a typed project name; an empty name falls back to the default. */
export function normalizeProjectTitle(value: string): string {
  const title = Array.from(value.replace(/\s+/g, ' ').trim())
    .slice(0, PROJECT_TITLE_MAX)
    .join('')
    .trim();
  return title || DEFAULT_PROJECT_TITLE;
}
export function initialState(): ProjectState {
  return {
    version: 1,
    title: DEFAULT_PROJECT_TITLE,
    camera: emptyCanvasCamera(),
    selected: null,
    sequence: [],
    cards: [],
  };
}
export const preferenceOnly = (value: Partial<AIConfig>): Omit<AIConfig, 'key'> => ({
  provider: value.provider || 'openai',
  baseUrl: value.baseUrl || '',
  imageModel: value.imageModel || '',
  videoModel: value.videoModel || '',
  imageSize: value.imageSize || '1536x1024',
  duration: Number(value.duration) || 5,
  videoRatio: value.videoRatio || '16:9',
  resolution: value.resolution || '720p',
  transport: value.transport === 'direct' ? 'direct' : 'proxy',
});
function safeSource(src: unknown): string {
  if (typeof src !== 'string') return '';
  if (src.startsWith('assets/')) return '/' + src;
  return /^(?:\/assets\/|https:\/\/|data:(?:image|video|audio)\/|blob:)/i.test(src) ? src : '';
}
function isLegacySample(card: Card): boolean {
  if (card.job || card.label === EXAMPLE_LABEL) return false;
  if (card.label === '演示图片' || card.label === '灵感样例') return true;
  if (
    card.motion &&
    card.label === '动态预览' &&
    typeof card.name === 'string' &&
    card.name.endsWith(' · 动态')
  )
    return true;
  return !card.provider && !card.mediaId && legacySampleSources.has(safeSource(card.src));
}
export function serializeWorkspace(project: WorkspaceSnapshot): WorkspaceSnapshot {
  // Allowlist fields so API credentials and unrelated UI state cannot enter an export.
  const cards = project.cards
    .filter(card => !card.sessionOnly)
    .map(card => {
      const value: Card = {
        id: card.id,
        x: card.x,
        y: card.y,
        name: card.name,
        kind: card.kind,
        src: card.mediaId ? '' : safeSource(card.src),
      };
      const fields = [
        'crop',
        'tone',
        'motion',
        'label',
        'size',
        'ratio',
        'provider',
        'duration',
        'poster',
        'mediaId',
        'remoteTemporary',
        'prompt',
        'sourceId',
        'takeGroupId',
        'referenceIds',
        'cast',
        'storyboard',
        'lastFrameId',
        'soundReferences',
        'textIds',
        'linkNames',
        'role',
        'noteId',
        'model',
        'mimeType',
        'requestId',
        'generatedAt',
      ] as const;
      for (const key of fields)
        if (card[key] !== undefined) Object.assign(value, { [key]: card[key] });
      const line = readShotLine(card.lineAtGeneration);
      if (line) value.lineAtGeneration = line;
      if (card.generationConfig) value.generationConfig = preferenceOnly(card.generationConfig);
      if (card.job)
        value.job = {
          id: card.job.id || '',
          provider: card.job.provider,
          status: card.job.status,
          prompt: card.job.prompt || card.prompt || '',
          config: preferenceOnly(card.job.config),
          error: card.job.error,
          progress: card.job.progress,
          ...(card.job.engine ? { engine: true, grid: readPendingGrid(card.job.grid) } : {}),
        };
      if (value.job && value.job.status !== 'succeeded') value.src = PENDING_MEDIA;
      return value;
    });
  const ids = new Set(cards.map(card => card.id));
  const notes = restoreNotes(project.notes);
  const sounds = restoreSounds(project.sounds, cards);
  return {
    version: 1,
    title: project.title,
    ...(project.production ? { production: cleanProduction(project.production) } : {}),
    ...(project.world ? { world: cleanProjectWorld(project.world) } : {}),
    ...(project.fineCut ? { fineCut: { projectId: project.fineCut.projectId } } : {}),
    ...(project.reviews?.length ? { reviews: readReviews(project.reviews) } : {}),
    ...(notes.length ? { notes } : {}),
    camera: { ...project.camera },
    selected: project.selected && ids.has(project.selected) ? project.selected : null,
    cards,
    sequence: project.sequence
      .filter(shot => ids.has(shot.cardId))
      .map(({ id, cardId, duration, from, volume, fadeIn, fadeOut }) => ({
        id,
        cardId,
        duration,
        ...(from ? { from } : {}),
        ...(volume !== undefined && volume < 1 ? { volume } : {}),
        ...(fadeIn ? { fadeIn } : {}),
        ...(fadeOut ? { fadeOut } : {}),
      })),
    ...(project.film ? { film: { x: project.film.x, y: project.film.y } } : {}),
    ...(normalizeConsistency(project.consistency, cards)
      ? { consistency: normalizeConsistency(project.consistency, cards) }
      : {}),
    ...(project.discardedCost ? { discardedCost: project.discardedCost } : {}),
    ...(restoreSubtitles(project.subtitles).length
      ? { subtitles: restoreSubtitles(project.subtitles) }
      : {}),
    ...(restoreMusic(project.music, cards) ? { music: restoreMusic(project.music, cards) } : {}),
    ...(sounds.length ? { sounds } : {}),
    ...(restoreVoices(project.voices) ? { voices: restoreVoices(project.voices) } : {}),
  };
}
export function serializeCheckpoints(checkpoints: ProjectCheckpoint[] = []): ProjectCheckpoint[] {
  return checkpoints.slice(-8).map(checkpoint => ({
    id: checkpoint.id,
    name: checkpoint.name.slice(0, 80),
    createdAt: checkpoint.createdAt,
    state: serializeWorkspace(checkpoint.state),
  }));
}
export function serializeProject(project: ProjectState): ProjectState {
  const value: ProjectState = serializeWorkspace(project);
  if (project.director) value.director = restoreDirector(project.director);
  if (project.usage?.length) value.usage = readUsage(project.usage);
  if (project.scriptVersions?.length) value.scriptVersions = cleanVersions(project.scriptVersions);
  if (project.workflow) value.workflow = restoreWorkflow(project.workflow, false);
  if (project.checkpoints?.length) value.checkpoints = serializeCheckpoints(project.checkpoints);
  const consistency = normalizeConsistency(project.consistency, value.cards);
  if (consistency) value.consistency = consistency;
  return value;
}
function restoreWorkspace(input: unknown): WorkspaceSnapshot {
  const fallback = initialState();
  if (!input || typeof input !== 'object') return fallback;
  const saved = input as Partial<ProjectState>;
  if (saved.version !== 1 || !Array.isArray(saved.cards) || !Array.isArray(saved.sequence))
    return fallback;
  const seen = new Set<string>();
  const cards = saved.cards
    .filter(card => {
      if (
        !card ||
        typeof card.id !== 'string' ||
        seen.has(card.id) ||
        !Number.isFinite(card.x) ||
        !Number.isFinite(card.y) ||
        isLegacySample(card)
      )
        return false;
      seen.add(card.id);
      return Boolean(card.mediaId || (safeSource(card.src) && !card.src.startsWith('blob:')));
    })
    .map(raw => {
      const card = {
        ...raw,
        name: typeof raw.name === 'string' ? raw.name : t('未命名素材'),
        src: raw.mediaId ? MISSING_MEDIA : safeSource(raw.src),
        missingMedia: Boolean(raw.mediaId),
      } as Card;
      if (typeof card.prompt !== 'string') delete card.prompt;
      if (typeof card.sourceId !== 'string') delete card.sourceId;
      if (typeof card.lastFrameId !== 'string') delete card.lastFrameId;
      if (card.generationConfig) card.generationConfig = preferenceOnly(card.generationConfig);
      if (Array.isArray(card.soundReferences))
        card.soundReferences = card.soundReferences
          .filter(
            item =>
              item &&
              typeof item.cardId === 'string' &&
              Number.isFinite(item.from) &&
              Number.isFinite(item.length),
          )
          .map(({ cardId, from, length }) => ({ cardId, from, length }));
      else delete card.soundReferences;
      if (typeof card.takeGroupId !== 'string' || !card.takeGroupId.trim()) delete card.takeGroupId;
      if (card.storyboard !== undefined) {
        const shot = cleanStoryboard(card.storyboard);
        if (shot) card.storyboard = shot;
        else delete card.storyboard;
      }
      // Existing shots first opened after the upgrade start at the line in that save.
      const line =
        readShotLine(card.lineAtGeneration) ?? (card.storyboard ? frameLine(card) : undefined);
      if (line) card.lineAtGeneration = line;
      else delete card.lineAtGeneration;
      if (card.cast !== undefined) {
        const cast = cleanProjectWorld({ id: 'card', cast: card.cast })?.cast ?? [];
        if (cast.length) card.cast = cast;
        else delete card.cast;
      }
      if (
        !Array.isArray(card.referenceIds) ||
        !card.referenceIds.every(id => typeof id === 'string')
      )
        delete card.referenceIds;
      if (!Array.isArray(card.textIds) || !card.textIds.every(id => typeof id === 'string'))
        delete card.textIds;
      if (
        typeof card.linkNames !== 'object' ||
        card.linkNames === null ||
        !Object.values(card.linkNames).every(name => typeof name === 'string')
      )
        delete card.linkNames;
      if (typeof card.noteId !== 'string') delete card.noteId;
      if (!validRole(card.role)) delete card.role;
      if (card.job) {
        card.job = {
          ...card.job,
          grid: card.job.engine ? readPendingGrid(card.job.grid) : undefined,
          prompt: card.job.prompt || card.prompt || '',
          config: preferenceOnly(card.job.config || {}),
        };
        // The engine's own cards are settled by the engine when the project opens.
        if (!card.job.engine && ['submitting', 'queued', 'running'].includes(card.job.status))
          card.job = {
            ...card.job,
            status: 'paused',
            error: card.job.id
              ? t('页面已刷新，可继续查询此任务')
              : t('未取得任务号，请在供应商后台确认提交状态'),
          };
      }
      return card;
    });
  const title = typeof saved.title === 'string' ? saved.title.slice(0, 100) : fallback.title;
  const notes = restoreNotes(saved.notes);
  return {
    version: 1,
    ...(notes.length ? { notes } : {}),
    title: title === '森林来信' && !cards.length ? fallback.title : title,
    ...(saved.production ? { production: cleanProduction(saved.production) } : {}),
    ...(cleanProjectWorld(saved.world) ? { world: cleanProjectWorld(saved.world) } : {}),
    ...(typeof saved.fineCut?.projectId === 'string' &&
    /^[\w-]{1,128}$/.test(saved.fineCut.projectId)
      ? { fineCut: { projectId: saved.fineCut.projectId } }
      : {}),
    ...(Array.isArray(saved.reviews) ? { reviews: readReviews(saved.reviews) } : {}),
    cards,
    selected:
      typeof saved.selected === 'string' && cards.some(card => card.id === saved.selected)
        ? saved.selected
        : null,
    sequence: saved.sequence
      .filter(
        shot => shot && typeof shot.id === 'string' && cards.some(card => card.id === shot.cardId),
      )
      .map(shot => ({
        id: shot.id,
        cardId: shot.cardId,
        duration: clamp(Number(shot.duration) || 4, MIN_SHOT, 15),
        ...(Number(shot.from) > 0 ? { from: Number(shot.from) } : {}),
        ...(Number(shot.volume) >= 0 && Number(shot.volume) < 1
          ? { volume: Number(shot.volume) }
          : {}),
        ...(Number(shot.fadeIn) > 0 ? { fadeIn: Number(shot.fadeIn) } : {}),
        ...(Number(shot.fadeOut) > 0 ? { fadeOut: Number(shot.fadeOut) } : {}),
      })),
    ...(restoreSounds(saved.sounds, cards).length
      ? { sounds: restoreSounds(saved.sounds, cards) }
      : {}),
    ...(restoreVoices(saved.voices) ? { voices: restoreVoices(saved.voices) } : {}),
    ...(Number.isFinite(saved.film?.x) && Number.isFinite(saved.film?.y)
      ? { film: { x: saved.film!.x, y: saved.film!.y } }
      : {}),
    ...(restoreMusic(saved.music, cards) ? { music: restoreMusic(saved.music, cards) } : {}),
    ...(restoreSubtitles(saved.subtitles).length
      ? { subtitles: restoreSubtitles(saved.subtitles) }
      : {}),
    ...(Number.isFinite(saved.discardedCost) && saved.discardedCost! > 0
      ? { discardedCost: saved.discardedCost }
      : {}),
    camera: {
      x: Number.isFinite(saved.camera?.x) ? saved.camera!.x : fallback.camera.x,
      y: Number.isFinite(saved.camera?.y) ? saved.camera!.y : fallback.camera.y,
      zoom: Number.isFinite(saved.camera?.zoom)
        ? clamp(saved.camera!.zoom, MIN_ZOOM, MAX_ZOOM)
        : fallback.camera.zoom,
    },
  };
}

export function restoreProject(input: unknown): ProjectState {
  const value: ProjectState = restoreWorkspace(input);
  if (!input || typeof input !== 'object' || (input as ProjectState).version !== 1) return value;
  const saved = input as ProjectState;
  if (saved.director) value.director = restoreDirector(saved.director);
  const history = collectUsage(readUsage(saved.usage), value.cards, 0);
  if (history?.length) value.usage = history;
  if (Array.isArray(saved.scriptVersions))
    value.scriptVersions = cleanVersions(saved.scriptVersions);
  value.workflow = restoreWorkflow(saved.workflow);
  value.consistency = normalizeConsistency(saved.consistency, value.cards);
  if (Array.isArray(saved.checkpoints))
    value.checkpoints = saved.checkpoints
      .slice(-8)
      .filter(
        checkpoint =>
          checkpoint &&
          typeof checkpoint.id === 'string' &&
          typeof checkpoint.name === 'string' &&
          checkpoint.state?.version === 1,
      )
      .map(checkpoint => ({
        id: checkpoint.id,
        name: checkpoint.name.slice(0, 80),
        createdAt: Number(checkpoint.createdAt) || 0,
        state: restoreWorkspace(checkpoint.state),
      }));
  return value;
}
