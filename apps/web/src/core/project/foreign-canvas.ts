import type { Card, Note, ProjectState } from '../../types';
import { addReference, DRAFT_LABEL } from '../canvas/card-links';
import { NOTE_LIMIT, NOTE_TEXT_MAX, NOTE_TITLE_MAX } from '../canvas/notes';
import { MAX_ZOOM, MIN_ZOOM } from '../canvas/canvas-camera';
import { initialState, PENDING_MEDIA } from './project';
import { randomId } from './random-id';

export type CanvasImportSummary = {
  format: string;
  cards: number;
  notes: number;
  links: number;
  skippedLinks: number;
  remote: number;
  missing: number;
  skippedNodes: string[];
  shortenedNotes: number;
};
type Row = Record<string, unknown>;
const row = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
type Entity = Card | Note;

// Tapnow Studio V2.6-1 writes a 2.5.7 project or a 2.8 selection. The other supported
// envelopes are BeefTV's normalized LibTV/TapNow import responses, not native cloud projects.
function identify(data: Row) {
  if (!Array.isArray(data.nodes) || !Array.isArray(data.connections)) return;
  if (
    (data.version === '2.5.7' && typeof data.projectName === 'string') ||
    (data.version === '2.8' && data.type === 'workflow')
  )
    return 'Tapnow Studio V2.6';
  if (!str(data.batchId) || typeof data.projectName !== 'string') return;
  if (str(data.projectUuid)) return 'BeefTV · LibTV';
  if (str(data.shareId)) return 'BeefTV · TapNow';
}

function tapNode(n: Row) {
  const type = str(n.type);
  const settings = row(n.settings);
  const source = str(n.content);
  const kind =
    type === 'preview'
      ? str(n.previewType) || 'image'
      : (
          {
            'text-node': 'text',
            'novel-input': 'text',
            'input-image': 'image',
            'video-input': 'video',
            'gen-image': 'image',
            'gen-video': 'video',
          } as Record<string, string>
        )[type];
  return {
    kind,
    title: str(n.title),
    content: kind === 'text' ? str(settings.text) || str(settings.content) || source : source,
    prompt: str(settings.prompt) || str(settings.imagePrompt) || str(settings.videoPrompt),
    model: str(settings.model),
    draft: type === 'gen-image' || type === 'gen-video',
  };
}

function importNode(n: Row, state: ProjectState, summary: CanvasImportSummary): Entity | undefined {
  if (
    !str(n.id) ||
    typeof n.x !== 'number' ||
    !Number.isFinite(n.x) ||
    typeof n.y !== 'number' ||
    !Number.isFinite(n.y)
  )
    return;
  const { kind, title, content, prompt, model, draft } = summary.format.startsWith('Tapnow Studio')
    ? tapNode(n)
    : {
        kind: str(n.type),
        title: str(n.title),
        content: str(n.content),
        prompt: str(n.prompt),
        model: str(n.model),
        draft: n.status === 'idle',
      };
  const id = randomId();
  const position = { id, x: n.x, y: n.y };
  if (kind === 'text') {
    if ((state.notes?.length ?? 0) >= NOTE_LIMIT) return;
    if (content.length > NOTE_TEXT_MAX || title.length > NOTE_TITLE_MAX) summary.shortenedNotes++;
    const note: Note = {
      ...position,
      kind: 'text',
      title: (title || '文字').slice(0, NOTE_TITLE_MAX),
      text: content.slice(0, NOTE_TEXT_MAX),
    };
    (state.notes ??= []).push(note);
    return note;
  }
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return;
  const card: Card = {
    ...position,
    kind,
    name: title || { image: '图片', video: '视频', audio: '声音' }[kind],
    src: '',
    ...(prompt && { prompt }),
    ...(model && { model }),
  };
  if (content.startsWith('data:' + kind + '/')) card.src = content;
  else if (/^https:\/\//i.test(content)) {
    card.src = content;
    summary.remote++;
  } else if (draft && !content) {
    card.label = DRAFT_LABEL;
    card.src = PENDING_MEDIA;
  } else {
    card.mediaId = 'unavailable-' + id;
    summary.missing++;
  }
  if (typeof n.durationMs === 'number' && Number.isFinite(n.durationMs) && n.durationMs > 0)
    card.duration = n.durationMs / 1000;
  state.cards.push(card);
  return card;
}

function connect(state: ProjectState, from?: Entity, to?: Entity) {
  if (!from || !to || from === to || !('src' in to)) return false;
  if (!('src' in from)) {
    if (to.textIds?.includes(from.id)) return false;
    (to.textIds ??= []).push(from.id);
    return true;
  }
  if (from.kind === 'audio' && to.kind === 'video' && from.duration) {
    if (to.soundReferences?.some(r => r.cardId === from.id)) return false;
    (to.soundReferences ??= []).push({ cardId: from.id, from: 0, length: from.duration });
    return true;
  }
  return addReference(state, from.id, to.id);
}

export function parseForeignCanvas(input: unknown, filename?: string) {
  const outer = row(input);
  const data = identify(outer) ? outer : row(outer.data);
  const format = identify(data);
  if (!format || !Array.isArray(data.nodes) || !Array.isArray(data.connections)) return;
  const state = initialState();
  state.title = str(data.projectName) || filename?.replace(/\.json$/i, '') || format;
  const summary: CanvasImportSummary = {
    format,
    cards: 0,
    notes: 0,
    links: 0,
    skippedLinks: 0,
    remote: 0,
    missing: 0,
    shortenedNotes: 0,
    skippedNodes: [],
  };
  const ids = new Map<string, Entity>();
  for (const raw of data.nodes) {
    const n = row(raw);
    const id = str(n.id);
    const target = ids.has(id) ? undefined : importNode(n, state, summary);
    if (target) ids.set(id, target);
    else summary.skippedNodes.push(str(n.title) || str(n.type) || id || '未知节点');
  }
  summary.cards = state.cards.length;
  summary.notes = state.notes?.length ?? 0;
  for (const raw of data.connections) {
    const edge = row(raw);
    const tap = format.startsWith('Tapnow Studio');
    const source = ids.get(str(tap ? edge.from : edge.fromNodeId));
    const target = ids.get(str(tap ? edge.to : edge.toNodeId));
    if (connect(state, source, target)) summary.links++;
    else summary.skippedLinks++;
  }
  if (!ids.size) throw new Error('此画布没有可识别的素材或文字节点');
  const view = row(data.view);
  if (
    typeof view.x === 'number' &&
    Number.isFinite(view.x) &&
    typeof view.y === 'number' &&
    Number.isFinite(view.y) &&
    typeof view.zoom === 'number' &&
    Number.isFinite(view.zoom) &&
    view.zoom > 0
  )
    state.camera = {
      x: view.x,
      y: view.y,
      zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom)),
    };
  else {
    const points = Array.from(ids.values());
    const left = points.reduce((v, p) => Math.min(v, p.x), Infinity);
    const top = points.reduce((v, p) => Math.min(v, p.y), Infinity);
    state.camera = { zoom: 0.65, x: 70 - left * 0.65, y: 60 - top * 0.65 };
  }
  return { state, summary };
}
