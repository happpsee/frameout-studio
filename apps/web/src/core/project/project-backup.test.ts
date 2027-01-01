import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIConfig, Card, ProjectState } from '../../types';
import { loadDesktopStorage, PROJECTS_INDEX_KEY, readStoredValue } from './desktop-storage';
import { getMedia, putMedia } from './media-store';
import { initialState, PENDING_MEDIA, preferenceOnly } from './project';
import { createProjectBackup, importProjectBackup } from './project-backup';
import { createProject, listProjects, projectDataKeys } from './projects';

const card = (id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card => ({
  id,
  kind,
  name: id,
  x: 0,
  y: 0,
  src: '',
  ...extra,
});
async function device() {
  const files = new Map<string, ArrayBuffer>();
  const read = vi.fn(async (key: string) => files.get(key) ?? null);
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, data);
  });
  vi.stubGlobal('frameoutDesktop', { storage: { read, write } });
  await loadDesktopStorage();
  return { files, read, write };
}
const contents = (id: string): ProjectState =>
  JSON.parse(readStoredValue(projectDataKeys(id).project)!);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(() => vi.unstubAllGlobals());

describe('portable project backups', () => {
  it('moves media and checkpoint-only files to fresh storage, preserving cuts, takes, workflow bindings and reference links', async () => {
    await device();
    const media = await putMedia(new Blob(['original picture'], { type: 'image/png' }));
    const video = await putMedia(new Blob(['video content'], { type: 'video/mp4' }));
    const audio = await putMedia(new Blob(['audio content'], { type: 'audio/wav' }));
    const old = await putMedia(new Blob(['old frame'], { type: 'image/png' }));
    const project = initialState();
    const config = preferenceOnly({ provider: 'ark', key: 'never-back-this-up' } as AIConfig);
    project.title = '版本 1';
    project.cards = [
      card('still', 'image', { mediaId: media, role: 'character' }),
      card('shared', 'image', { mediaId: media, referenceIds: ['still'] }),
      card('clip', 'video', {
        mediaId: video,
        takeGroupId: 'take-a',
        lastFrameId: 'still',
        soundReferences: [{ cardId: 'sound', from: 0, length: 2 }],
        sourceId: 'still',
        generationConfig: config,
      }),
      card('sound', 'audio', { mediaId: audio, duration: 5 }),
    ];
    project.sequence = [
      { id: 'shot', cardId: 'clip', duration: 3, from: 1, volume: 0.7, fadeOut: 0.5 },
    ];
    project.subtitles = [
      { id: 'sub', text: '开场', at: 1, length: 1, follow: { shotId: 'shot', time: 2 } },
    ];
    project.sounds = [
      { id: 'mix', cardId: 'sound', mode: 'mix', from: 0, at: 1, length: 2, volume: 0.5 },
    ];
    project.music = { cardId: 'sound', align: 'start', from: 0, fadeIn: 0, fadeOut: 0, volume: 1 };
    project.consistency = { references: ['still'], notes: '同一人' };
    project.notes = [{ id: 'note', x: 1, y: 2, kind: 'script', title: '脚本', text: '开场' }];
    project.workflow = {
      id: 'plan',
      status: 'running',
      createdAt: 1,
      events: [],
      config,
      steps: [
        {
          id: 'step',
          mode: 'video',
          prompt: '开场',
          status: 'running',
          inputs: [{ source: 'card', id: 'still', role: 'firstFrame' }],
          config,
        },
      ],
    };
    project.checkpoints = [
      {
        id: 'v1',
        name: '初稿',
        createdAt: 1,
        state: {
          ...initialState(),
          cards: [card('old', 'image', { mediaId: old }), project.cards[0]],
        },
      },
    ];
    const backup = await createProjectBackup(project);
    const target = await device();
    const { project: restored, missingMedia } = await importProjectBackup(backup);
    const saved = contents(restored.id);
    expect(missingMedia).toBe(0);
    expect(restored.shotCount).toBe(1);
    expect(saved.sequence).toEqual(project.sequence);
    expect(saved.sounds).toEqual(project.sounds);
    expect(saved.music).toEqual(project.music);
    expect(saved.subtitles).toEqual(project.subtitles);
    expect(saved.notes).toEqual(project.notes);
    expect(saved.consistency).toEqual(project.consistency);
    expect(saved.workflow).toMatchObject({
      status: 'paused',
      steps: [{ status: 'paused', inputs: project.workflow.steps[0].inputs, config }],
    });
    expect(saved.cards[2]).toMatchObject({
      takeGroupId: 'take-a',
      sourceId: 'still',
      lastFrameId: 'still',
      generationConfig: config,
      soundReferences: project.cards[2].soundReferences,
    });
    expect(saved.cards[1].referenceIds).toEqual(['still']);
    const id = saved.cards[0].mediaId!;
    expect(id).not.toBe(media);
    expect(saved.cards[1].mediaId).toBe(id);
    expect(saved.checkpoints?.[0].state.cards[1].mediaId).toBe(id);
    expect(await (await getMedia(id))?.text()).toBe('original picture');
    expect(await (await getMedia(saved.cards[2].mediaId!))?.text()).toBe('video content');
    expect(await (await getMedia(saved.cards[3].mediaId!))?.text()).toBe('audio content');
    expect(await (await getMedia(saved.checkpoints![0].state.cards[0].mediaId!))?.text()).toBe(
      'old frame',
    );
    expect([...target.files.keys()].filter(key => key.startsWith('media-'))).toHaveLength(4);
    expect(listProjects()[0].id).toBe(restored.id);
  });

  it('embeds files that were available only in the current session and refuses unavailable media', async () => {
    const project = initialState();
    project.cards = [card('session', 'image', { sessionOnly: true, src: 'blob:session' })];
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(new Blob(['session bytes'], { type: 'image/png' })));
    vi.stubGlobal('fetch', fetch);
    const backup = await createProjectBackup(project);
    await device();
    const imported = await importProjectBackup(backup);
    const restored = contents(imported.project.id).cards[0];
    expect(await (await getMedia(restored.mediaId!))?.text()).toBe('session bytes');
    expect(restored.sessionOnly).toBeUndefined();
    expect(project.cards[0].sessionOnly).toBe(true);
    fetch.mockRejectedValue(new Error('offline'));
    await expect(createProjectBackup(project)).rejects.toThrow('session');
  });

  it('bounds remote reads and keeps a checkpoint video when its optional poster has expired', async () => {
    await device();
    const mediaId = await putMedia(new Blob(['archived footage'], { type: 'video/mp4' }));
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      queueMicrotask(() => controller.abort(new DOMException('timed out', 'TimeoutError')));
      return controller.signal;
    });
    const fetch = vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_, reject) => {
          options.signal!.addEventListener('abort', () => reject(options.signal!.reason));
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const project = initialState();
    const clip = card('archive', 'video', { mediaId, poster: 'https://example.org/expired.jpg' });
    project.checkpoints = [
      {
        id: 'old',
        name: '第一版',
        createdAt: 1,
        state: { ...initialState(), cards: [clip, { ...clip, id: 'copy' }] },
      },
    ];
    const backup = await createProjectBackup(project);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(10_000);
    const { project: imported } = await importProjectBackup(backup);
    const versions = contents(imported.id).checkpoints![0].state.cards;
    expect(versions.every(item => !item.poster)).toBe(true);
    expect(await (await getMedia(versions[0].mediaId!))?.text()).toBe('archived footage');
    expect(clip.poster).toBe('https://example.org/expired.jpg');
    project.cards = [card('远程原片', 'video', { src: 'https://example.org/video.mp4' })];
    await expect(createProjectBackup(project)).rejects.toThrow('远程原片」超时');
    expect(timeout).toHaveBeenCalledWith(90_000);
  });

  it('disconnects pending jobs on restored copies, preserving the source and project library', async () => {
    // Browser project storage (localStorage); no media store is needed for an unfinished task.
    const original = createProject('原工程');
    const project = initialState();
    project.cards = [
      card('pending', 'image', {
        src: PENDING_MEDIA,
        job: {
          id: 'engine-task',
          engine: true,
          provider: 'ark',
          status: 'running',
          prompt: '海面',
          config: preferenceOnly({}),
        },
      }),
    ];
    const backup = await createProjectBackup(project);
    const result = await importProjectBackup(backup);
    expect(listProjects()).toHaveLength(2);
    expect(result.project.id).not.toBe(original.id);
    expect(contents(result.project.id).cards[0]).toMatchObject({
      label: '图片生成失败',
      job: { id: '', status: 'failed', prompt: '海面' },
    });
    expect(contents(result.project.id).cards[0].job?.engine).toBeUndefined();
    expect(project.cards[0].job).toMatchObject({
      id: 'engine-task',
      engine: true,
      status: 'running',
    });
  });

  it('imports legacy JSON, keeping cuts when the original binary is missing', async () => {
    await device();
    const source = initialState();
    source.cards = [
      card('lost', 'video', { mediaId: 'media-gone' }),
      card('expired', 'image', { src: 'blob:old-session' }),
    ];
    source.sequence = [
      { id: 'shot', cardId: 'lost', duration: 3 },
      { id: 'still', cardId: 'expired', duration: 1 },
    ];
    const { project, missingMedia } = await importProjectBackup(new Blob([JSON.stringify(source)]));
    expect(missingMedia).toBe(2);
    expect(contents(project.id).cards[0].mediaId).not.toBe('media-gone');
    expect(contents(project.id).sequence).toEqual(source.sequence);
  });

  it('rejects damaged metadata or media before writing, and releases staged media when a commit fails', async () => {
    const { files, write } = await device();
    const original = createProject('保留原工程');
    const media = await putMedia(new Blob(['keep me'], { type: 'image/png' }));
    const state = { ...initialState(), cards: [card('img', 'image', { mediaId: media })] };
    const backup = await createProjectBackup(state);
    const before = new Map(files);
    const bytes = new Uint8Array(await backup.arrayBuffer());
    for (const at of [18, bytes.length - 1]) {
      const bad = bytes.slice();
      bad[at] ^= 255;
      await expect(importProjectBackup(new Blob([bad]))).rejects.toThrow('不完整');
    }
    await expect(importProjectBackup(backup.slice(0, -1))).rejects.toThrow('不完整');
    expect(files).toEqual(before);
    write.mockImplementation(async (key, data) => {
      if (key === PROJECTS_INDEX_KEY) throw new Error('disk full');
      files.set(key, data);
    });
    await expect(importProjectBackup(backup)).rejects.toThrow('disk full');
    expect(listProjects().map(entry => entry.id)).toEqual([original.id]);
    expect(await (await getMedia(media))?.text()).toBe('keep me');
    for (const [key, data] of files) if (!before.has(key)) expect(data.byteLength).toBe(0);
  });
});
