import { msg } from '../../i18n';
import { IMAGINEART_IMAGE, PROVIDER_CAPABILITIES } from '@frameout/shared';
import type { Card, Consistency, ProjectState, Provider, ReferenceRole } from '../../types';

export const MAX_REFERENCES = 4;
export const referenceLimit = (provider: Provider) =>
  provider === 'imagineart' ? IMAGINEART_IMAGE.maxReferences : MAX_REFERENCES;
export const MAX_NOTES = 1000;
// Longest side sent to the provider: enough for faces and costume detail, small enough for the relay.
const REFERENCE_EDGE = 1536;

export const usableReference = (card?: Card): card is Card =>
  Boolean(card && card.kind === 'image' && !card.missingMedia && !card.job);

/** Valid, de-duplicated settings; references must point at existing image cards. */
export function normalizeConsistency(input: unknown, cards: Card[]): Consistency | undefined {
  if (!input || typeof input !== 'object') return;
  const value = input as Partial<Consistency>;
  const notes = typeof value.notes === 'string' ? value.notes.trim().slice(0, MAX_NOTES) : '';
  const images = new Set(cards.filter(card => card.kind === 'image').map(card => card.id));
  const references = Array.isArray(value.references)
    ? [
        ...new Set(
          value.references.filter((id): id is string => typeof id === 'string' && images.has(id)),
        ),
      ].slice(0, MAX_REFERENCES)
    : [];
  return notes || references.length ? { notes, references } : undefined;
}

export function referenceCards(project: Pick<ProjectState, 'cards' | 'consistency'>): Card[] {
  return (project.consistency?.references ?? [])
    .map(id => project.cards.find(card => card.id === id))
    .filter(usableReference);
}

export const REFERENCE_ROLES: Record<ReferenceRole, { label: string; guide: string }> = {
  character: {
    get label() {
      return msg('角色', 'Character');
    },
    get guide() {
      return msg(
        '角色，保持长相、发型和服装一致',
        'Character: keep the face, hair and outfit consistent',
      );
    },
  },
  scene: {
    get label() {
      return msg('场景', 'Scene');
    },
    get guide() {
      return msg('场景，保持环境和光线一致', 'Scene: match the setting and lighting');
    },
  },
  prop: {
    get label() {
      return msg('道具', 'Prop');
    },
    get guide() {
      return msg('道具，保持外形一致', 'Prop: keep its appearance consistent');
    },
  },
  style: {
    get label() {
      return msg('风格', 'Style');
    },
    get guide() {
      return msg('只参考画风和色调', 'Use only the visual style and color palette');
    },
  },
};
const ROLE_ORDER: (ReferenceRole | undefined)[] = [
  undefined,
  'character',
  'scene',
  'prop',
  'style',
];
/** The next choice when the role button is pressed; after the last one it is unset again. */
export const nextRole = (role?: ReferenceRole) =>
  ROLE_ORDER[(ROLE_ORDER.indexOf(role) + 1) % ROLE_ORDER.length];
export const validRole = (role: unknown): role is ReferenceRole =>
  typeof role === 'string' && role in REFERENCE_ROLES;

/**
 * Tells the model what each reference image is for, in the order the images are sent.
 * Says nothing when no reference has a role, so untagged projects send the prompt as before.
 */
export function withReferenceRoles(prompt: string, references: Card[]): string {
  if (!references.some(card => card.role)) return prompt;
  const lines = references.map((card, index) =>
    card.role
      ? msg(
          `参考图 ${index + 1}：${REFERENCE_ROLES[card.role].guide}`,
          `Reference ${index + 1}: ${REFERENCE_ROLES[card.role].guide}`,
        )
      : '',
  );
  return `${prompt}\n\n${lines.filter(Boolean).join(msg('；', '; '))}`;
}

/** The shared notes go first: image models weigh the start of a prompt most. */
export function withNotes(prompt: string, notes = ''): string {
  return notes.trim()
    ? msg(
        `统一设定（所有镜头保持一致）：${notes.trim()}\n\n${prompt}`,
        `Shared notes for all shots: ${notes.trim()}\n\n${prompt}`,
      )
    : prompt;
}

/** Providers with at least one image model that accepts references. */
export const supportsReferences = (provider: Provider) =>
  PROVIDER_CAPABILITIES[provider].references;

/** Reads a card's image and re-encodes it as a JPEG data URL no larger than REFERENCE_EDGE. */
export async function encodeReference(card: Card, signal?: AbortSignal): Promise<string> {
  const response = await fetch(card.src, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok)
    throw new Error(
      msg(`参考图「${card.name}」无法读取`, `Could not read reference image “${card.name}”.`),
    );
  const bitmap = await createImageBitmap(await response.blob()).catch(() => {
    throw new Error(
      msg(
        `参考图「${card.name}」不是可用的图片`,
        `“${card.name}” is not a usable reference image.`,
      ),
    );
  });
  try {
    const scale = Math.min(1, REFERENCE_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(16, Math.round(bitmap.width * scale));
    canvas.height = Math.max(16, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    bitmap.close();
  }
}
