import { Blob as NodeBlob } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { initialState, preferenceOnly, serializeProject } from './project';
import { importProjectBackup } from './project-backup';
import { prepareProject } from './projects';
import ProjectBackupDialog from './ProjectBackupDialog';

const button = (name: string) => screen.getByRole('button', { name });
const files: Blob[] = [];
const downloaded: string[] = [];
function open(getProject: () => Promise<ProjectState>) {
  const close = vi.fn();
  const view = render(<ProjectBackupDialog title="潮汐" getProject={getProject} onClose={close} />);
  return { ...view, close };
}
function snapshot() {
  let finish!: (value: ProjectState) => void;
  const pending = new Promise<ProjectState>(resolve => {
    finish = resolve;
  });
  return { pending, finish };
}
function project() {
  return {
    ...initialState(),
    title: '潮汐',
    cards: ['晨光', '海岸'].map((name, i) => ({
      id: String(i),
      kind: 'image' as const,
      name,
      x: 0,
      y: 0,
      src: 'https://media.example.test/' + i,
      generationConfig: { ...preferenceOnly({}), key: 'fixture-only-secret' },
    })),
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  setLocale('zh-CN');
  vi.stubGlobal('Blob', NodeBlob);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  URL.createObjectURL = vi.fn((file: Blob) => {
    files.push(file);
    return 'blob:backup';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push(this.download);
  });
  files.length = downloaded.length = 0;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLocale('zh-CN');
});

it('shows the current file and verified count on slow exports, cancels and retries', async () => {
  const picture = () => new Response(new Blob(['original'], { type: 'image/png' }));
  let signal!: AbortSignal;
  const fetch = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>(async () => picture())
    .mockResolvedValueOnce(picture())
    .mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          signal = init.signal!;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
  vi.stubGlobal('fetch', fetch);
  open(async () => project());
  fireEvent.click(button('下载完整备份'));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.queryByRole('progressbar')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(100));
  const progress = screen.getByRole('progressbar');
  expect(progress).toHaveProperty('max', 2);
  expect(progress).toHaveProperty('value', 1);
  expect(screen.getByRole('status').textContent).toContain('海岸');
  fireEvent.click(button('取消备份'));
  expect(signal.aborted).toBe(true);
  expect(downloaded).toEqual([]);
  expect(screen.getByRole('status').textContent).toContain('已取消');
  await act(async () => {
    fireEvent.click(button('重新备份'));
  });
  expect(downloaded).toEqual(['潮汐.frameout']);
  expect(await files[0].text()).not.toContain('fixture-only-secret');
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('已开始下载');
});

it('isolates a retry from a cancelled project snapshot that resolves late', async () => {
  const first = snapshot();
  const second = snapshot();
  open(vi.fn().mockReturnValueOnce(first.pending).mockReturnValueOnce(second.pending));
  fireEvent.click(button('下载完整备份'));
  await act(() => vi.advanceTimersByTimeAsync(200));
  fireEvent.click(button('取消备份'));
  fireEvent.click(button('重新备份'));
  await act(async () => {
    first.finish({ ...initialState(), title: '旧的快照' });
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(downloaded).toEqual([]);
  expect(button('取消备份')).toBeTruthy();
  await act(async () => {
    second.finish({ ...initialState(), title: '新的快照' });
  });
  expect(downloaded).toEqual(['新的快照.frameout']);
});

it.each(['关闭', 'unmount'])('stops downloads when the dialog goes away via %s', async mode => {
  const first = snapshot();
  const view = open(() => first.pending);
  fireEvent.click(button('下载完整备份'));
  if (mode === '关闭') {
    fireEvent.click(button('关闭'));
    expect(view.close).toHaveBeenCalledOnce();
  } else view.unmount();
  await act(async () => {
    first.finish(initialState());
  });
  expect(files).toEqual([]);
});

it('shows a localized retry after an error, and still exports only sanitized JSON without fetching media', async () => {
  setLocale('en');
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  open(async () => project());
  await act(async () => {
    fireEvent.click(button('Download complete backup'));
  });
  expect(screen.getByRole('alert').textContent).toContain('Could not back up “晨光”');
  expect(button('Retry backup')).toBeTruthy();
  await act(async () => {
    fireEvent.click(button('Export project structure as JSON'));
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(downloaded).toEqual(['潮汐-项目.json']);
  const json = await files[0].text();
  expect(JSON.parse(json).cards).toHaveLength(2);
  expect(json).not.toContain('fixture-only-secret');
  expect(screen.getByRole('status').textContent).toContain('Project JSON download started');
});

it('leaves the export idle when a cancelled JSON snapshot eventually arrives', async () => {
  const first = snapshot();
  open(() => first.pending);
  fireEvent.click(button('仅导出结构 JSON'));
  await act(() => vi.advanceTimersByTimeAsync(200));
  fireEvent.click(button('取消导出'));
  await act(async () => {
    first.finish(initialState());
  });
  expect(files).toEqual([]);
  expect(button('重新导出 JSON')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('导出已取消');
});

async function exportLayout(state: ProjectState, english = false) {
  const fetch = vi.fn().mockRejectedValue(new Error('No network'));
  vi.stubGlobal('fetch', fetch);
  setLocale(english ? 'en' : 'zh-CN');
  const original = JSON.stringify(state);
  open(async () => state);
  await act(async () => {
    fireEvent.click(button(english ? 'Export project structure as JSON' : '仅导出结构 JSON'));
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(JSON.stringify(state)).toBe(original);
  expect(downloaded).toHaveLength(1);
  return files[0].text();
}

it('retains session-only storyboard cards, cut points and the soundtrack on a JSON round trip', async () => {
  const source = project();
  const frame: Card = {
    ...source.cards[0],
    src: 'blob:private-frame',
    poster: 'data:image/png;base64,private-frame',
    sessionOnly: true,
    storyboard: { seconds: 4, framing: '中景', motion: '平移', dialogue: '起风了' },
  };
  const clip: Card = {
    id: 'clip',
    name: '镜头',
    x: 100,
    y: 150,
    kind: 'video',
    src: 'blob:private-video',
    poster: 'blob:private-poster',
    duration: 12,
    sessionOnly: true,
    sourceId: frame.id,
    lastFrameId: frame.id,
    referenceIds: [frame.id],
    soundReferences: [{ cardId: 'sound', from: 1, length: 2 }],
  };
  const sound: Card = {
    id: 'sound',
    name: '旁白',
    x: 90,
    y: 180,
    kind: 'audio',
    src: 'blob:private-audio',
    duration: 8,
    sessionOnly: true,
  };
  const state: ProjectState = {
    ...source,
    selected: clip.id,
    cards: [frame, clip, sound],
    sequence: [{ id: 's', cardId: 'clip', from: 2.25, duration: 4.5, volume: 0.6 }],
    sounds: [
      {
        id: 'voice',
        cardId: 'sound',
        mode: 'mix',
        at: 1,
        from: 2,
        length: 3.5,
        volume: 0.7,
        follow: { shotId: 's', time: 3.25 },
      },
    ],
    music: { cardId: 'sound', from: 0.25, fadeIn: 0.2, fadeOut: 0.3, volume: 0.1, align: 'start' },
    subtitles: [
      { id: 'title', text: '风起', at: 1, length: 2, follow: { shotId: 's', time: 3.25 } },
    ],
  };
  const json = await exportLayout(state);
  const saved = JSON.parse(json);
  expect(saved.cards).toHaveLength(3);
  expect(json).not.toMatch(/private-|fixture-only-secret|sessionOnly/);
  expect(screen.getByRole('status').textContent).toContain('临时素材');
  expect(serializeProject(state).cards).toEqual([]);
  const result = await importProjectBackup(files[0]);
  expect(result.missingMedia).toBe(3);
  const restored = await prepareProject(result.project.id);
  expect(restored.cards.every(card => card.missingMedia)).toBe(true);
  expect(restored.selected).toBe(clip.id);
  expect(restored.cards[0].storyboard).toMatchObject(frame.storyboard!);
  expect(restored.cards[1]).toMatchObject({
    duration: 12,
    sourceId: frame.id,
    lastFrameId: frame.id,
    referenceIds: [frame.id],
    soundReferences: clip.soundReferences,
  });
  expect(restored.sequence).toEqual(state.sequence);
  expect(restored.sounds).toEqual(state.sounds);
  expect(restored.subtitles).toEqual(state.subtitles);
  expect(restored.music).toEqual(state.music);
});

it('hides expired links across versions, reuses only matching sources and keeps lasting media', async () => {
  const [photo, stable] = project().cards;
  const src = 'https://temporary.invalid/video?token=private-result';
  const poster = 'https://temporary.invalid/poster?token=private-poster';
  const shot: Card = { ...photo, src, poster, remoteTemporary: true };
  const earlier = { ...photo, src: 'blob:private-previous', sessionOnly: true };
  const state: ProjectState = {
    ...project(),
    cards: [shot, { ...stable, poster }],
    checkpoints: [
      {
        id: 'v1',
        name: 'first',
        createdAt: 1,
        state: {
          ...initialState(),
          cards: [earlier],
          sequence: [{ id: 'original', cardId: photo.id, duration: 4 }],
        },
      },
      {
        id: 'v2',
        name: 'next',
        createdAt: 2,
        state: { ...initialState(), cards: [{ ...photo, src }] },
      },
    ],
  };
  const text = await exportLayout(state, true);
  expect(text).not.toMatch(/private-|fixture-only-secret|remoteTemporary|sessionOnly/);
  expect(text).toContain(stable.src);
  expect(screen.getByRole('status').textContent).toMatch(/temporary/i);
  const result = await importProjectBackup(files[0]);
  expect(result.missingMedia).toBe(2);
  const restored = await prepareProject(result.project.id);
  const [first, second] = restored.checkpoints!;
  expect(first.state.sequence).toEqual(state.checkpoints![0].state.sequence);
  expect(first.state.cards[0].mediaId).not.toBe(restored.cards[0].mediaId);
  expect(second.state.cards[0].mediaId).toBe(restored.cards[0].mediaId);
  expect(restored.cards[1].src).toBe(stable.src);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps a stored file ID when dropping transient preview URLs', async () => {
  const [card] = project().cards;
  const text = await exportLayout({
    ...project(),
    cards: [
      {
        ...card,
        mediaId: 'media-local',
        src: 'blob:private-local',
        poster: 'blob:private-preview',
      },
    ],
  });
  expect(text).not.toContain('private-');
  expect(JSON.parse(text).cards[0].mediaId).toBe('media-local');
  expect(screen.getByRole('status').textContent).not.toContain('临时素材');
});

it('does not include previews from older blob-only cards even without a session flag', async () => {
  const [photo] = project().cards;
  const state = {
    ...project(),
    cards: [
      { ...photo, src: 'blob:private-original', poster: 'data:image/png;base64,private-preview' },
    ],
  };
  const text = await exportLayout(state, true);
  expect(text).not.toContain('private-');
  expect(screen.getByRole('status').textContent).toContain('1 temporary file');
  const result = await importProjectBackup(files[0]);
  expect(result.missingMedia).toBe(1);
});
