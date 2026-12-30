import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { cardBlob } from '../canvas/assets/shelf';
import { discardImportedMedia, putMedia } from '../project/media-store';
import { initialState } from '../project/project';
import SaveToWorld from './SaveToWorld';
import {
  createAsset,
  createWorld,
  editLibrary,
  loadLibrary,
  removeAsset,
  resetLibraryForTests,
  UnconfirmedLibrarySave,
  WORLDS_KEY,
} from './world-library';

vi.mock('../canvas/assets/shelf', () => ({
  cardBlob: vi.fn(async () => new Blob(['sheet'], { type: 'image/png' })),
}));
vi.mock('../project/media-store', async importOriginal => ({
  ...(await importOriginal<typeof import('../project/media-store')>()),
  putMedia: vi.fn(async () => 'media-sheet'),
  discardImportedMedia: vi.fn(async () => {}),
}));

const card: Card = { id: 'picture', name: '小雨', src: 'blob:sheet', x: 0, y: 0, kind: 'image' };
const destination = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '世界观' });
const save = () => screen.getByRole<HTMLButtonElement>('button', { name: '存入' });
const choose = (value: string) => fireEvent.change(destination(), { target: { value } });

function open(worldId?: string) {
  const project: ProjectState = initialState();
  if (worldId) project.world = { id: worldId, cast: [{ assetId: 'old', lookId: 'before' }] };
  const update = vi.fn<UpdateProject>(change => change(project));
  const onClose = vi.fn();
  const toast = vi.fn();
  render(
    <SaveToWorld card={card} project={project} update={update} toast={toast} onClose={onClose} />,
  );
  return { project, update, onClose, toast };
}

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
});
afterEach(cleanup);

it('requires an explicit destination if the imported project world is missing', async () => {
  await createWorld('不相关的世界');
  const chosen = await createWorld('雨港');
  const { update, onClose } = open('missing');
  expect(screen.getByRole('status').textContent).toContain('未找到');
  expect(destination().selectedOptions[0].disabled).toBe(true);
  expect(save().disabled).toBe(true);
  fireEvent.click(save());
  expect(cardBlob).not.toHaveBeenCalled();

  choose(chosen.id);
  fireEvent.click(save());
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect((await loadLibrary()).assets.map(asset => asset.worldId)).toEqual([chosen.id]);
  expect(update).not.toHaveBeenCalled();
});

it('lets a project with a missing world explicitly create a new destination', async () => {
  await loadLibrary();
  const { update, onClose } = open('missing');
  expect(save().disabled).toBe(true);
  choose('');
  expect(save().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('新世界观的名字'), { target: { value: '雨港' } });
  fireEvent.click(save());
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const { worlds, assets } = await loadLibrary();
  expect(worlds.map(world => world.name)).toEqual(['雨港']);
  expect(assets[0].worldId).toBe(worlds[0].id);
  expect(update).not.toHaveBeenCalled();
});

it('waits for the library and keeps the linked world even if it is not first', async () => {
  await createWorld('山城');
  const linked = await createWorld('雨港');
  resetLibraryForTests();
  const { project, onClose } = open(linked.id);
  expect(screen.getByRole('status').textContent).toContain('加载');
  await screen.findByRole('option', { name: '雨港' });
  expect(destination().value).toBe(linked.id);
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const [asset] = (await loadLibrary()).assets;
  expect(asset.worldId).toBe(linked.id);
  expect(project.world?.cast.map(entry => entry.assetId)).toEqual(['old', asset.id]);
});

it('initializes an unlinked project from the loaded list and keeps an explicit new choice', async () => {
  const first = await createWorld('山城');
  resetLibraryForTests();
  open();
  await screen.findByRole('option', { name: '山城' });
  expect(destination().value).toBe(first.id);
  choose('');
  const field = screen.getByLabelText<HTMLInputElement>('新世界观的名字');
  fireEvent.change(field, { target: { value: '雨港' } });
  await act(async () => {
    await createWorld('沙漠');
  });
  expect(destination().value).toBe('');
  expect(field.value).toBe('雨港');
});

it('still creates a first world and joins its cast for an unlinked project', async () => {
  await loadLibrary();
  const { project, onClose } = open();
  fireEvent.change(screen.getByLabelText('新世界观的名字'), { target: { value: '雨港' } });
  fireEvent.click(save());
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const { worlds, assets } = await loadLibrary();
  expect(project.world).toEqual({
    id: worlds[0].id,
    cast: [{ assetId: assets[0].id, lookId: assets[0].looks[0].id }],
  });
});

it('does not silently switch to a different world if the current choice disappears', async () => {
  const first = await createWorld('山城');
  const chosen = await createWorld('雨港');
  open();
  choose(chosen.id);
  await act(async () => {
    await editLibrary(draft => void draft.worlds.pop());
  });
  expect(save().disabled).toBe(true);
  expect(destination().value).not.toBe(first.id);
  choose(first.id);
  expect(save().disabled).toBe(false);
});

it('requires a new choice if the selected character disappears before saving a look', async () => {
  const world = await createWorld('雨港');
  const actor = await createAsset(world.id, 'character', '小雨');
  open(world.id);
  const looks = screen.getByRole('combobox', { name: '新的，或者已有的再加一个造型' });
  fireEvent.change(looks, { target: { value: actor.id } });
  await act(async () => {
    await removeAsset(actor.id);
  });
  expect(save().disabled).toBe(true);
  fireEvent.change(looks, { target: { value: '' } });
  expect(save().disabled).toBe(false);
});

it('recovers from a failed initial read without overwriting the saved worlds', async () => {
  const world = await createWorld('雨港');
  resetLibraryForTests();
  const read = Storage.prototype.getItem;
  let unavailable = true;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (unavailable && key === WORLDS_KEY) throw new Error('storage unavailable');
    return read.call(this, key);
  });
  const write = vi.spyOn(Storage.prototype, 'setItem');
  open(world.id);
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: '存入' })).toBeNull();
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('option', { name: '雨港' });
  expect(destination().value).toBe(world.id);
  expect(write).not.toHaveBeenCalled();
});

async function chooseLook() {
  const world = await createWorld('雨港');
  const actor = await createAsset(world.id, 'character', '小雨');
  const view = open(world.id);
  const looks = screen.getByRole('combobox', { name: '新的，或者已有的再加一个造型' });
  fireEvent.change(looks, { target: { value: actor.id } });
  fireEvent.change(screen.getByLabelText('造型名'), { target: { value: '冬装' } });
  return { ...view, actor };
}

it('writes the new look and its picture together before adding the look to the cast', async () => {
  const { actor, project, onClose } = await chooseLook();
  const write = vi.spyOn(Storage.prototype, 'setItem');
  fireEvent.click(save());
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(write.mock.calls.filter(([key]) => key === WORLDS_KEY)).toHaveLength(1);
  const look = (await loadLibrary()).assets[0].looks[1];
  expect(look).toMatchObject({
    name: '冬装',
    images: [{ mediaId: 'media-sheet', view: '正面' }],
  });
  expect(project.world?.cast.at(-1)).toEqual({ assetId: actor.id, lookId: look.id });
  expect(discardImportedMedia).not.toHaveBeenCalled();
});

it.each(['removed', 'moved', 'reclassified'])(
  'rolls back a new picture if its target is %s during the card read',
  async change => {
    const other = await createWorld('山城');
    const { actor, update, toast, onClose } = await chooseLook();
    let finish!: (picture: Blob) => void;
    vi.mocked(cardBlob).mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
    fireEvent.click(save());
    await act(async () => {
      if (change === 'removed') await removeAsset(actor.id);
      else
        await editLibrary(draft => {
          if (change === 'moved') draft.assets[0].worldId = other.id;
          else draft.assets[0].kind = 'prop';
        });
    });
    finish(new Blob(['sheet'], { type: 'image/png' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(update).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(discardImportedMedia).toHaveBeenCalledWith('media-sheet');
    expect((await loadLibrary()).assets[0]?.looks.length ?? 0).toBeLessThanOrEqual(1);
  },
);

it('cleans up a failed picture write without saving an empty look', async () => {
  const { toast, update } = await chooseLook();
  vi.mocked(putMedia).mockImplementationOnce(async (_, unconfirmed) => {
    unconfirmed?.('media-unsure');
    throw new Error('offline');
  });
  fireEvent.click(save());
  await waitFor(() => expect(toast).toHaveBeenCalledWith('offline'));
  expect((await loadLibrary()).assets[0].looks).toHaveLength(1);
  expect(discardImportedMedia).toHaveBeenCalledWith('media-unsure');
  expect(update).not.toHaveBeenCalled();
});

it.each([new Error('full'), new UnconfirmedLibrarySave('offline')])(
  'only deletes the new picture after a confirmed save failure (%s)',
  async error => {
    const { toast, update, onClose } = await chooseLook();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw error;
    });
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(error.message));
    expect((await loadLibrary()).assets[0].looks).toHaveLength(1);
    expect(putMedia).toHaveBeenCalledOnce();
    if (error instanceof UnconfirmedLibrarySave)
      expect(discardImportedMedia).not.toHaveBeenCalled();
    else expect(discardImportedMedia).toHaveBeenCalledWith('media-sheet');
    expect(update).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  },
);

it('routes a damaged library to recovery without offering a new empty destination', async () => {
  localStorage.setItem(WORLDS_KEY, '{');
  const { update, onClose } = open();
  expect((await screen.findByRole('alert')).textContent).toContain('项目大厅');
  expect(screen.queryByRole('button', { name: '存入' })).toBeNull();
  expect(cardBlob).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(localStorage.getItem(WORLDS_KEY)).toBe('{');
});
