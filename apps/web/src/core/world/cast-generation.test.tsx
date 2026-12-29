import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '@frameout/shared';
import { useGeneration } from '../generation/useGeneration';
import { initialState } from '../project/project';
import { defaults } from '../../shell/settings/preferences';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { resetLibraryForTests, WORLDS_KEY } from './world-library';

vi.mock('@frameout/shared', async importOriginal => ({
  ...(await importOriginal<typeof import('@frameout/shared')>()),
  createClient: vi.fn(),
}));
vi.mock('../project/media-store', async importOriginal => ({
  ...(await importOriginal<typeof import('../project/media-store')>()),
  putMedia: vi.fn(async () => 'media-result'),
  getMedia: vi.fn(async () => new Blob(['sheet'], { type: 'image/png' })),
}));
vi.mock('../generation/consistency', async importOriginal => ({
  ...(await importOriginal<typeof import('../generation/consistency')>()),
  encodeReference: vi.fn(async (card: Card) => `data:image/jpeg;base64,${card.id}`),
}));
const client = { generateImage: vi.fn(), submitVideo: vi.fn(), getVideo: vi.fn() };

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
  vi.mocked(createClient).mockReturnValue(client as never);
  client.generateImage.mockResolvedValue({
    src: 'data:image/png;base64,aA==',
    provider: 'ark',
    model: 'image-model',
  });
  const NativeURL = URL;
  vi.stubGlobal(
    'URL',
    class extends NativeURL {
      static createObjectURL = vi.fn(() => 'blob:sheet');
      static revokeObjectURL = vi.fn();
    },
  );
  localStorage.setItem(
    WORLDS_KEY,
    JSON.stringify({
      worlds: [{ id: 'hp', name: '哈利波特宇宙', setting: '魔法世界', createdAt: 0 }],
      assets: [
        {
          id: 'dumbledore',
          worldId: 'hp',
          kind: 'character',
          name: '邓布利多',
          aliases: ['校长'],
          description: '银白长须',
          looks: [
            {
              id: 'old',
              name: '老年',
              description: '',
              images: [{ mediaId: 'media-front', view: '正面' }],
            },
          ],
          createdAt: 0,
        },
      ],
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('sends the sheet and description of the cast a shot names, and records them on the card', async () => {
  let project: ProjectState = {
    ...initialState(),
    world: { id: 'hp', cast: [{ assetId: 'dumbledore', lookId: 'old' }] },
  };
  const update = vi.fn<UpdateProject>(recipe => {
    const next = structuredClone(project);
    recipe(next);
    project = next;
  });
  const hook = renderHook(() =>
    useGeneration({ getProject: () => project, update, toast: vi.fn() }),
  );
  act(() => {
    hook.result.current.setConfig({ ...defaults('ark'), key: 'test-key' });
    hook.result.current.setPrompt('校长举起魔杖');
  });
  await act(() => hook.result.current.generate());
  const sent = client.generateImage.mock.calls[0][0];
  expect(sent.references).toEqual(['data:image/jpeg;base64,cast:media-front']);
  expect(sent.prompt).toContain('邓布利多：银白长须');
  expect(sent.prompt).toContain('世界设定：魔法世界');
  // The model is told whose picture it is.
  expect(sent.prompt).toContain('参考图 1：邓布利多的正面');
  const card = project.cards.at(-1)!;
  expect(card.cast).toEqual([
    { assetId: 'dumbledore', lookId: 'old', revision: expect.any(Number) },
  ]);
  // The sheet is not a card on the canvas: no reference line points at it.
  expect(card.referenceIds).toBeUndefined();
});
