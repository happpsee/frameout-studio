import { Blob as NodeBlob } from 'node:buffer';
import { MAX_MEDIA_BYTES } from '@frameout/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import { DRAFT_LABEL } from '../canvas/card-links';
import { loadDesktopStorage, PROJECTS_INDEX_KEY as index } from './desktop-storage';
import { getMedia } from './media-store';
import { PENDING_MEDIA } from './project';
import { prepareProject } from './projects';
import { browserUploadChoices, uploadBrowserProjects } from './upload-local';

const id = 'abc0123456789def';
const main = 'frameout-project-' + id;
const history = 'frameout-checkpoints-' + id;
const title = '雪山来信';
const url = 'https://images.example.test/result?signed=hidden-value';
const movie = 'https://images.example.test/movie?signature=private-value';
const temporary = {
  id: 'c',
  x: 1,
  y: 2,
  name: '开场',
  kind: 'image',
  src: url,
  remoteTemporary: true,
};
const canvas = (...cards: object[]) => ({ version: 1, cards, sequence: [], extension: '保留' });
const versions = (...cards: object[]) => [{ id: 'v', name: '初稿', state: canvas(...cards) }];
const select = () => uploadBrowserProjects(undefined, { selected: new Set([id]) });
const image = (body = 'picture') =>
  new Response(body, { headers: { 'content-type': 'image/png' } });
const fetch = vi.fn(async (src: string, _options?: RequestInit) => {
  if (src === url) return image();
  if (src === movie) return new Response('movie', { headers: { 'content-type': 'video/mp4' } });
  throw new Error('Unexpected request');
});

const stored = new Map<string, ArrayBuffer>();
const text = (key: string) => new TextDecoder().decode(stored.get(key));
const write = vi.fn(async (key: string, data: ArrayBuffer) => {
  stored.set(key, data);
});
const create = vi.fn(async (key: string, data: ArrayBuffer, versions?: ArrayBuffer | null) => {
  if (stored.has(key)) expect(stored.get(key)).toEqual(data);
  stored.set(key, data);
  if (versions) stored.set(history, versions);
});

beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', fetch);
  stored.clear();
  localStorage.clear();
  localStorage.setItem(index, JSON.stringify({ version: 1, projects: [{ id, title }] }));
  localStorage.setItem(main, JSON.stringify(canvas(temporary)));
  setServerStorage({
    read: async key => stored.get(key) ?? null,
    create,
    write,
    versionedIndex: true,
  });
  await loadDesktopStorage();
});
afterEach(() => {
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each(['inline', 'separate'])(
  'copies temporary images and past videos once with %s history without altering local files',
  async placement => {
    const external = 'https://original.example.test/permanent';
    const initial = canvas(
      { ...temporary, poster: movie },
      { ...temporary, id: 'b' },
      {
        ...temporary,
        id: 'permanent',
        src: external,
        remoteTemporary: false,
      },
    );
    const past = versions(temporary, {
      ...temporary,
      kind: 'video',
      id: 'movie',
      src: movie,
      job: { status: 'succeeded' },
    });
    localStorage.setItem(
      index,
      JSON.stringify({ version: 1, projects: [{ id, title, coverSrc: url, coverKind: 'image' }] }),
    );
    localStorage.setItem(
      main,
      JSON.stringify({ ...initial, ...(placement === 'inline' && { checkpoints: past }) }),
    );
    localStorage.setItem(history, placement === 'inline' ? '{ignored' : JSON.stringify(past));
    const before = { ...localStorage };
    expect(browserUploadChoices()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    await expect(select()).resolves.toBe(1);
    expect(fetch.mock.calls.map(([src]) => src)).toEqual([url, movie]);
    for (const [, options] of fetch.mock.calls) {
      expect(options).toMatchObject({
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: expect.anything(),
      });
      expect(options?.headers).toBeUndefined();
    }
    const body = JSON.parse(text(main));
    expect(body.extension).toBe('保留');
    const mediaId = body.cards[0].mediaId;
    expect(mediaId).toMatch(/^media-[a-f0-9]{32}$/);
    expect(body.cards[0].src).toBe('');
    expect(body.cards[0].remoteTemporary).toBeUndefined();
    expect(body.cards[1].mediaId).toBe(mediaId);
    expect(body.cards[2].src).toBe(external);
    expect(JSON.parse(text(index)).projects[0].coverMediaId).toBe(mediaId);
    expect([text(main), text(history), text(index)].join('')).not.toMatch(
      /hidden-value|private-value/,
    );
    expect(stored.has(history)).toBe(placement === 'separate');
    const reopened = await prepareProject(id);
    const [old, clip] = reopened.checkpoints![0].state.cards;
    expect(old.mediaId).toBe(mediaId);
    expect(clip.mediaId).not.toBe(mediaId);
    expect(await (await getMedia(mediaId))?.text()).toBe('picture');
    expect(await (await getMedia(clip.mediaId!))?.text()).toBe('movie');
    expect(create.mock.calls).toHaveLength(3);
    expect({ ...localStorage }).toEqual(before);
  },
);

it('never contacts an unselected result, a draft, an unfinished job or a permanent link', async () => {
  localStorage.setItem(
    index,
    JSON.stringify({ version: 1, projects: [{ id, title }, { id: 'other' }] }),
  );
  localStorage.setItem('frameout-project-other', JSON.stringify(canvas(temporary)));
  localStorage.setItem(
    main,
    JSON.stringify(
      canvas(
        { ...temporary, label: DRAFT_LABEL },
        { ...temporary, id: 'pending', job: { status: 'running' } },
        {
          ...temporary,
          id: 'stable',
          remoteTemporary: false,
          src: 'https://permanent.example.test/',
        },
      ),
    ),
  );
  await expect(select()).resolves.toBe(1);
  expect(fetch).not.toHaveBeenCalled();
  expect(text(main)).not.toContain('hidden-value');
  expect(JSON.parse(text(main)).cards[0].src).toBe(PENDING_MEDIA);
  expect(stored.has('frameout-project-other')).toBe(false);
});

it('requires an explicit selection before requesting a temporary result', async () => {
  await expect(uploadBrowserProjects()).rejects.toThrow(title);
  expect(fetch).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each([
  'http://a.example.test/',
  'https://who:secret@example.test/',
  'blob:expired',
  '/assets/cover.webp',
])('blocks an unsafe temporary source %s before fetch', async src => {
  localStorage.setItem(main, JSON.stringify(canvas({ ...temporary, src })));
  await expect(select()).rejects.toThrow(title);
  expect(fetch).not.toHaveBeenCalled();
  expect(stored.size).toBe(0);
});

it.each([
  ['expired', () => new Response(null, { status: 403 })],
  ['html', () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } })],
  ['wrong kind', () => new Response('sound', { headers: { 'content-type': 'audio/wav' } })],
  ['partial', () => new Response('cut', { status: 206, headers: { 'content-type': 'image/png' } })],
  [
    'range with OK status',
    () =>
      new Response('cut', {
        headers: { 'content-type': 'image/png', 'content-range': 'bytes 0-2/19' },
      }),
  ],
  ['empty', () => image('')],
  [
    'oversized',
    () =>
      new Response('x', {
        headers: { 'content-type': 'image/png', 'content-length': String(MAX_MEDIA_BYTES + 1) },
      }),
  ],
  [
    'timeout',
    () => {
      throw new DOMException('timeout', 'TimeoutError');
    },
  ],
] as const)(
  'rejects %s historical assets before sending any files and lets the user retry',
  async (_reason, reply) => {
    localStorage.setItem(main, JSON.stringify(canvas()));
    localStorage.setItem(history, JSON.stringify(versions(temporary)));
    fetch.mockImplementationOnce(async () => reply());
    const original = { ...localStorage };
    const result = await select().catch((error: unknown) => error);
    expect(result).toMatchObject({ message: expect.stringMatching(/雪山来信.*素材/) });
    expect(String(result)).not.toContain('hidden-value');
    expect(stored.size).toBe(0);
    expect({ ...localStorage }).toEqual(original);
    await expect(select()).resolves.toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it('rejects distinct types sharing a single URL before publication', async () => {
  localStorage.setItem(history, JSON.stringify(versions({ ...temporary, kind: 'video' })));
  await expect(select()).rejects.toThrow(title);
  expect(stored.size).toBe(0);
});

it('reuses the exact bytes of the interrupted project pair when a response is lost', async () => {
  create.mockImplementationOnce(async (key, data) => {
    stored.set(key, data);
  });
  create.mockImplementationOnce(async (key, data) => {
    stored.set(key, data);
    throw new Error('lost response');
  });
  await expect(select()).rejects.toThrow(title);
  expect(stored.has(main)).toBe(true);
  expect(stored.has(index)).toBe(false);
  const first = new Map(stored);
  await loadDesktopStorage();
  await expect(select()).resolves.toBe(1);
  expect(stored.size).toBe(3);
  expect(stored.get(main)).toEqual(first.get(main));
  expect(create.mock.calls[0][0]).toBe(create.mock.calls[2][0]);
});

it('removes obsolete signed covers and old posters even on cards without a temporary flag', async () => {
  localStorage.setItem(
    index,
    JSON.stringify({ version: 1, projects: [{ id, title, coverKind: 'video', coverSrc: movie }] }),
  );
  localStorage.setItem(
    main,
    JSON.stringify(
      canvas(temporary, {
        ...temporary,
        id: 'draft',
        kind: 'video',
        label: DRAFT_LABEL,
        src: movie,
      }),
    ),
  );
  localStorage.setItem(
    history,
    JSON.stringify(versions({ ...temporary, remoteTemporary: undefined, poster: movie })),
  );
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    await expect(select()).resolves.toBe(1);
    expect(timeout).toHaveBeenCalledWith(90_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect([text(main), text(history), text(index)].join('')).not.toMatch(
      /hidden-value|private-value/,
    );
    const [card] = JSON.parse(text(history))[0].state.cards;
    expect(card.mediaId).toBe(JSON.parse(text(main)).cards[0].mediaId);
  } finally {
    timeout.mockRestore();
  }
});

it('cancels a stream once it exceeds the limit even without a declared length', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let count = 0;
  const cancel = vi.fn();
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(chunk);
      if (++count > 110) controller.close();
    },
    cancel,
  });
  fetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'image/png' } }));
  await expect(select()).rejects.toThrow(title);
  expect(cancel).toHaveBeenCalled();
  expect(stored.size).toBe(0);
});
