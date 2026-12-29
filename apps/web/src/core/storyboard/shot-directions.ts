import type { StoryboardShot } from './shot-cards';

export const directionLabels = {
  framing: '景别',
  angle: '机位',
  motion: '运镜',
  lighting: '光线',
  grading: '调色',
  transition: '转场',
  music: '配乐情绪',
  effects: '音效',
  emotion: '台词情绪',
  tone: '语气',
};
export type Direction = keyof typeof directionLabels;
export type Directions = Record<Direction, string>;
export const directionKeys = Object.keys(directionLabels) as Direction[];

export function readDirections(item: Partial<Record<Direction, unknown>>): Directions {
  const result = {} as Directions;
  for (const key of directionKeys) {
    const value = item[key];
    result[key] = typeof value === 'string' ? value.trim().slice(0, 100) : '';
  }
  return result;
}

type Target = 'image' | 'video';
const still = new Set<Direction>(['framing', 'angle', 'lighting', 'grading']);
const delivery = new Set<Direction>(['emotion', 'tone']);

/** Keep visual instructions separate from movement and audio. Empty fields contribute no labels. */
export function directions(shot: Partial<Directions> & { dialogue: string }, target: Target) {
  return directionKeys.flatMap(key => {
    const value = shot[key]?.trim();
    if (!value || (target === 'image' && !still.has(key))) return [];
    if (delivery.has(key) && !shot.dialogue.trim()) return [];
    return [directionLabels[key] + '：' + value];
  });
}

export function shotText(description: string, shot: StoryboardShot | undefined, target: Target) {
  if (!shot || shot.manual) return description.trim();
  const parts = directions(shot, target);
  if (target === 'video' && shot.dialogue.trim()) parts.push('台词：' + shot.dialogue.trim());
  const text = description.trim();
  if (!text || !parts.length) return text || parts.join('；');
  return text + (/[。！？.!?]$/.test(text) ? ' ' : '；') + parts.join('；');
}

/** A generated picture stores the submitted prompt. Reopen just its editable description. */
export function shotDescription(prompt: string, shot: StoryboardShot | undefined) {
  const suffix = shotText('', shot, 'image');
  if (!suffix) return prompt;
  if (prompt === suffix) return '';
  const start = prompt.slice(0, -suffix.length - 1);
  return shotText(start, shot, 'image') === prompt ? start : prompt;
}

/** Extra instructions for the director, in addition to the existing framing, movement and line. */
export function directorDirections(shot: StoryboardShot, target: Target) {
  return directions({ ...shot, framing: '', motion: '' }, target).join('；');
}
