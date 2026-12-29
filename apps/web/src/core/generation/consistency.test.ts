import { pictureRoom } from '../world/cast';
import { referenceLimit } from './consistency';
import { describe, expect, it } from 'vitest';
import { restoreProject, serializeProject, initialState } from '../project/project';
import type { Card } from '../../types';

const image = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  x: 0,
  y: 0,
  name: id,
  kind: 'image',
  src: `https://media.example/${id}.png`,
  ...extra,
});

describe('shot consistency settings', () => {
  it('round-trips with the project and drops references to removed or session-only cards', () => {
    const project = {
      ...initialState(),
      cards: [image('keep'), image('temp', { sessionOnly: true })],
      consistency: { notes: '冷色调', references: ['keep', 'temp'] },
    };
    const saved = serializeProject(project);
    expect(saved.consistency).toEqual({ notes: '冷色调', references: ['keep'] });
    expect(restoreProject(JSON.parse(JSON.stringify(saved))).consistency).toEqual({
      notes: '冷色调',
      references: ['keep'],
    });
  });
});

it('reserves only the remaining ImagineArt 2.0 slots for cast pictures', () => {
  const settings = { provider: 'imagineart', video: false, base: 2 } as const;
  expect(referenceLimit(settings.provider)).toBe(3);
  expect(pictureRoom({ ...settings, imageModel: 'imagineart-2.0' })).toBe(1);
  expect(pictureRoom({ ...settings, imageModel: 'imagineart-1.5' })).toBe(0);
  expect(pictureRoom({ ...settings, base: 4 })).toBe(0);
});
