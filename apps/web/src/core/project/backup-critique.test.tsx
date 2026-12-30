import { Blob as NodeBlob } from 'node:buffer';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { setServerStorage } from '../../platform';
import { parseCritique } from '../director/critique';
import RegionNotes from '../director/RegionNotes';
import { loadDesktopStorage } from './desktop-storage';
import { getMedia, putMedia } from './media-store';
import { initialState, serializeProject } from './project';
import { createProjectBackup, importProjectBackup } from './project-backup';
import { prepareProject } from './projects';

async function device() {
  const files = new Map<string, ArrayBuffer>();
  setServerStorage({
    read: async key => files.get(key) ?? null,
    write: async (key, data) => {
      files.set(key, data);
    },
  });
  await loadDesktopStorage();
}

afterEach(() => {
  cleanup();
  setServerStorage(undefined);
  vi.unstubAllGlobals();
});

const picture = (mediaId?: string): Card => ({
  id: 'frame',
  kind: 'image',
  name: '街角',
  x: 0,
  y: 0,
  src: 'blob:preview',
  mediaId,
});
function critique(id: string, card: Card) {
  return {
    id,
    provider: 'ark' as const,
    model: 'vision',
    question: '点评',
    context: '',
    ...parseCritique(
      JSON.stringify({
        summary: '降低背景反差',
        regions: [{ image: 1, x: 10, y: 20, width: 30, height: 40, issue: id, prompt: '调暗路灯' }],
      }),
      [card],
    ),
  };
}

it.each(['frameout', 'json'])(
  'keeps critique overlays on the exact image through a %s round trip',
  async format => {
    vi.stubGlobal('Blob', NodeBlob);
    await device();
    const current = picture(await putMedia(new Blob(['new'], { type: 'image/png' })));
    const previous = picture(await putMedia(new Blob(['old'], { type: 'image/png' })));
    const project: ProjectState = {
      ...initialState(),
      cards: [current],
      checkpoints: [
        { id: 'v', name: '首版', createdAt: 1, state: { ...initialState(), cards: [previous] } },
      ],
      director: {
        provider: 'ark',
        model: 'vision',
        turns: [
          critique('当前', current),
          critique('首版', previous),
          critique('已删除', picture('media-gone')),
          critique('未绑定', picture()),
          critique('失效引用', picture('asset-0')),
        ],
      },
    };
    const original = structuredClone(project.director);
    const file =
      format === 'frameout'
        ? await createProjectBackup(project)
        : new Blob([JSON.stringify(serializeProject(project))]);
    expect(project.director).toEqual(original);
    if (format === 'frameout') await device();
    const result = await importProjectBackup(file);
    expect(result.missingMedia).toBe(0);
    const saved = await prepareProject(result.project.id);
    const image = saved.cards[0];
    const oldImage = saved.checkpoints![0].state.cards[0];
    expect(image.mediaId).not.toBe(current.mediaId);
    expect(oldImage.mediaId).not.toBe(previous.mediaId);
    expect(await (await getMedia(image.mediaId!))?.text()).toBe('new');
    expect(await (await getMedia(oldImage.mediaId!))?.text()).toBe('old');

    const turns = saved.director!.turns;
    const panel = (index: number, card: Card) => (
      <RegionNotes
        regions={turns[index].regions!}
        cards={[{ ...card, src: 'blob:loaded', missingMedia: false }]}
      />
    );
    const { rerender } = render(panel(0, image));
    expect(screen.queryByRole('img')).toBeTruthy();
    rerender(panel(1, image));
    expect(screen.queryByRole('img')).toBeNull();
    rerender(panel(1, oldImage));
    expect(screen.queryByRole('img')).toBeTruthy();
    rerender(panel(2, image));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('调暗路灯')).toBeTruthy();
    expect(turns[3].regions![0].mediaId).toBeUndefined();
    rerender(panel(4, image));
    expect(screen.queryByRole('img')).toBeNull();
  },
);
