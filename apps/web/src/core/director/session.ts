import { isProviderId } from '@frameout/shared';
import type { Card, Note, ProjectState, Provider } from '../../types';
import { CARD_WIDTH } from '../canvas/canvas-camera';
import { createNote, NOTE_LIMIT, NOTE_TEXT_MAX } from '../canvas/notes';
import { readyMedia } from '../generation/workflow-inputs';

import { critiqueText, readRegions, type CritiqueRegion } from './critique';

export interface DirectorTurn {
  regions?: CritiqueRegion[];
  id: string;
  provider: Provider;
  origin?: string;
  model: string;
  question: string;
  context: string;
  answer: string;
}
export interface DirectorSession {
  provider: Provider;
  origin?: string;
  model: string;
  turns: DirectorTurn[];
}
export const TURN_LIMIT = 16;
export const HISTORY_LIMIT = 6;
export const IMAGE_LIMIT = 4;
export const QUESTION_LIMIT = 4000;

// Origin excludes path, query and credentials. Reusing a model ID at a different host starts fresh context.
export function directorOrigin(base: string): string | undefined {
  try {
    const url = new URL(base);
    return url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function restoreDirector(value: unknown): DirectorSession | undefined {
  if (!value || typeof value !== 'object') return;
  const session = value as Partial<DirectorSession>;
  if (!isProviderId(session.provider) || typeof session.model !== 'string') return;
  const turns = (Array.isArray(session.turns) ? session.turns : [])
    .filter(
      t =>
        t &&
        typeof t.id === 'string' &&
        isProviderId(t.provider) &&
        [t.question, t.context, t.answer, t.model].every(x => typeof x === 'string') &&
        t.answer.trim(),
    )
    .slice(-TURN_LIMIT)
    .map(t => ({
      id: t.id.slice(0, 100),
      provider: t.provider,
      origin: directorOrigin(t.origin ?? ''),
      model: t.model.slice(0, 256),
      question: t.question.slice(0, QUESTION_LIMIT),
      context: t.context.slice(0, 8000),
      answer: t.answer,
      ...(t.regions && { regions: readRegions(t.regions) }),
    }));
  return {
    provider: session.provider,
    origin: directorOrigin(session.origin ?? ''),
    model: session.model.slice(0, 256),
    turns,
  };
}

export function directorContext(cards: Card[], note: Note | undefined, attach: boolean) {
  const images = attach
    ? cards.filter(c => c.kind === 'image' && readyMedia(c)).slice(0, IMAGE_LIMIT)
    : [];
  const metadata = cards.map((card, index) => {
    const image = images.indexOf(card);
    return [
      String(index + 1) + '. ' + card.name,
      card.kind,
      card.ratio,
      card.size,
      image >= 0 ? '随附图像 ' + (image + 1) : '仅素材信息',
      card.prompt?.slice(0, 500),
    ]
      .filter(Boolean)
      .join(' · ');
  });
  if (note) metadata.push('画布笔记「' + note.title + '」\n' + note.text);
  return { images, context: metadata.join('\n').slice(0, 8000) };
}
export const questionWithContext = (question: string, context: string) =>
  context ? question + '\n\n本轮画布素材\n' + context : question;

export function directorNotes(
  draft: ProjectState,
  turn: DirectorTurn,
  near?: { x: number; y: number },
) {
  const notes = (draft.notes ??= []);
  const text = critiqueText(turn.answer, turn.regions);
  const required = Math.ceil(text.length / NOTE_TEXT_MAX);
  if (required + notes.length > NOTE_LIMIT)
    throw new Error('画布的文本卡片空间不足，请先移除不再使用的笔记。');
  const point = near
    ? { x: near.x + CARD_WIDTH + 40, y: near.y }
    : {
        x: (60 - draft.camera.x) / draft.camera.zoom,
        y: (60 - draft.camera.y) / draft.camera.zoom,
      };
  for (let i = 0; i < required; i++) {
    const note = createNote('text', point, notes);
    note.title = ('导演笔记 · ' + turn.question).slice(0, 38) + (required > 1 ? ' ' + (i + 1) : '');
    note.text = text.slice(i * NOTE_TEXT_MAX, (i + 1) * NOTE_TEXT_MAX);
    notes.push(note);
  }
}
