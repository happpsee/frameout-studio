import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import { connectServerStorage } from './server-storage';
import type { Card } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { readBackup } from './backup-format';
import { encodeMedia } from './media-store';
import { initialState } from './project';
import { createProjectBackup, downloadProjectBackup, type BackupProgress } from './project-backup';
import * as checks from './checksum';

const image = (name: string, extra: Partial<Card> = {}): Card => ({
  id: name,
  kind: 'image',
  x: 0,
  y: 0,
  name,
  src: 'https://media.example.test/' + name,
  ...extra,
});
const timeoutSignal = AbortSignal.timeout.bind(AbortSignal);
const media = () => new Blob(['picture'], { type: 'image/png' });
beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setServerStorage(undefined);
  localStorage.clear();
});

it('does not offer a backup if an earlier version expects a different kind of the same media', async () => {
  const fetch = vi.fn(async () => new Response(media()));
  vi.stubGlobal('fetch', fetch);
  const first = image('封面');
  const project = initialState();
  project.cards = [first];
  project.checkpoints = [
    {
      id: 'v1',
      name: '旧版本',
      createdAt: 1,
      state: { ...initialState(), cards: [{ ...first, kind: 'video' }] },
    },
  ];
  await expect(createProjectBackup(project)).rejects.toThrow('无法备份');
  expect(fetch).toHaveBeenCalledOnce();
});

it('does not silently drop a dangling shot when writing a backup', async () => {
  const project = initialState();
  project.sequence = [{ id: 'shot', cardId: 'gone', duration: 4 }];
  await expect(createProjectBackup(project)).rejects.toThrow('无法备份');
});

it('refuses to package a truncated note from the live canvas', async () => {
  const project = initialState();
  project.notes = [{ id: 'n', x: 0, y: 0, kind: 'script', title: '开场', text: '字'.repeat(8001) }];
  await expect(createProjectBackup(project)).rejects.toThrow('无法备份');
});

it('reports unique files across the canvas and checkpoints and skips unfinished placeholders', async () => {
  const fetch = vi.fn(async () => new Response(media()));
  vi.stubGlobal('fetch', fetch);
  const project = initialState();
  const first = image('封面');
  project.cards = [first, image('重复', { src: first.src }), image('草稿', { label: DRAFT_LABEL })];
  project.checkpoints = [
    {
      id: 'v1',
      name: '第一版',
      createdAt: 1,
      state: { ...initialState(), cards: [first, image('旧图')] },
    },
  ];
  const events: BackupProgress[] = [];
  await createProjectBackup(project, { onProgress: progress => events.push(progress) });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    events.map(({ phase, completed, total, name }) => [phase, completed, total, name]),
  ).toEqual([
    ['reading', 0, 2, '封面'],
    ['checking', 0, 2, '封面'],
    ['reading', 1, 2, '旧图'],
    ['checking', 1, 2, '旧图'],
    ['packing', 2, 2, undefined],
  ]);
});

it.each(['media', 'poster', 'media without AbortSignal.any'])(
  'aborts a pending %s fetch and never falls through to another file',
  async kind => {
    if (kind === 'media without AbortSignal.any')
      vi.stubGlobal('AbortSignal', { timeout: timeoutSignal });
    const controller = new AbortController();
    const fetch = vi.fn(
      (_src: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const card = image(
      'asset',
      kind === 'poster' ? { poster: 'https://media.example.test/poster.png' } : {},
    );
    const job = downloadProjectBackup(
      { ...initialState(), cards: [card, image('later')] },
      { signal: controller.signal },
    );
    controller.abort();
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('does not use an alternative URL or trigger a download after a late local read', async () => {
  let finish!: () => void;
  const read = vi.fn(
    () =>
      new Promise<null>(resolve => {
        finish = () => resolve(null);
      }),
  );
  vi.stubGlobal('frameoutDesktop', { storage: { read } });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  const controller = new AbortController();
  const project = { ...initialState(), cards: [image('saved', { mediaId: 'media-one' })] };
  const job = downloadProjectBackup(project, { signal: controller.signal });
  controller.abort();
  finish();
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});

it('throws away an in-flight checksum after cancellation, including on the last file', async () => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', async () => new Response(media()));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  let started!: () => void;
  const checking = new Promise<void>(resolve => {
    started = resolve;
  });
  let finish!: () => void;
  vi.spyOn(checks, 'checksum').mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = () => resolve(0);
        started();
      }),
  );
  const progress = vi.fn();
  const job = downloadProjectBackup(
    { ...initialState(), cards: [image('last')] },
    { signal: controller.signal, onProgress: progress },
  );
  await checking;
  controller.abort();
  finish();
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'packing' }));
  expect(click).not.toHaveBeenCalled();
});

it('aborts a self-hosted media GET without falling back to the temporary URL', async () => {
  const controller = new AbortController();
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  });
  vi.stubGlobal('fetch', fetch);
  localStorage.setItem('frameout-account-session', 'fixture');
  await connectServerStorage();
  const job = downloadProjectBackup(
    { ...initialState(), cards: [image('saved', { mediaId: 'media-one' })] },
    { signal: controller.signal },
  );
  controller.abort();
  expect(fetch.mock.calls[1][1].signal).toBe(controller.signal);
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/storage', '/api/storage/media-one']);
});

it('cancels even at final packing before a download can start', async () => {
  const controller = new AbortController();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  const job = downloadProjectBackup(initialState(), {
    signal: controller.signal,
    onProgress: step => {
      if (step.phase === 'packing') controller.abort();
    },
  });
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(click).not.toHaveBeenCalled();
});

const partial = [{ status: 206 }, { status: 200, headers: { 'Content-Range': 'bytes 0-6/42' } }];

it.each(partial)(
  'never backs up a partial HTTP $status result from an older version',
  async init => {
    const source = image('片段');
    const project = {
      ...initialState(),
      checkpoints: [
        { id: 'v1', name: '旧版', createdAt: 1, state: { ...initialState(), cards: [source] } },
      ],
    };
    const fetch = vi.fn(async () => new Response(media(), init));
    vi.stubGlobal('fetch', fetch);
    await expect(createProjectBackup(project)).rejects.toThrow('片段');
    expect(fetch).toHaveBeenCalledOnce();

    // Retrying a complete response must work even without a length header.
    fetch.mockImplementationOnce(async () => new Response(media()));
    const backup = await readBackup(await createProjectBackup(project), {});
    expect(await backup.blobs!.get('asset-0')!.text()).toBe('picture');
  },
);

it.each(partial)(
  'rejects partial HTTP $status storage reads even with an intact MIME header',
  async init => {
    const prefix = await encodeMedia(media());
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/storage' ? Response.json({ enabled: true }) : new Response(prefix, init),
    );
    localStorage.setItem('frameout-account-session', 'fixture');
    await connectServerStorage();
    const stored = image('原图', { mediaId: 'media-file', src: '' });
    await expect(createProjectBackup({ ...initialState(), cards: [stored] })).rejects.toThrow(
      '原图',
    );
  },
);

it('discards a partial optional thumbnail before decoding it and keeps the original video', async () => {
  const poster = new Response(media(), { status: 206 });
  const decode = vi.spyOn(poster, 'blob');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(poster)
      .mockResolvedValueOnce(new Response(new Blob(['original'], { type: 'video/mp4' }))),
  );
  const video = image('海面', { kind: 'video', poster: 'https://media.example.test/poster' });
  const backup = await readBackup(
    await createProjectBackup({ ...initialState(), cards: [video] }),
    {},
  );
  expect(decode).not.toHaveBeenCalled();
  expect(backup.state.cards[0].poster).toBeUndefined();
  expect(await backup.blobs!.get('asset-0')!.text()).toBe('original');
});
