import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaults } from '../../shell/settings/preferences';
import { initialState } from '../project/project';
import type { ProjectState } from '../../types';
import FilmTimeline from './FilmTimeline';

const api = vi.hoisted(() => ({ heardLines: vi.fn(), voiceKey: vi.fn(), speechWav: vi.fn() }));
vi.mock('../voice/voices', async importOriginal => ({
  ...(await importOriginal<object>()),
  heardLines: api.heardLines,
  voiceKey: api.voiceKey,
}));
vi.mock('./speech-media', async importOriginal => ({
  ...(await importOriginal<object>()),
  speechWav: api.speechWav,
}));

const cue = { text: '海上', at: 0, length: 1 };
beforeEach(() => {
  vi.resetAllMocks();
  api.speechWav.mockResolvedValue(new ArrayBuffer(100));
  api.heardLines.mockResolvedValue([cue]);
  api.voiceKey.mockReturnValue('fixture');
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(cleanup);

function example() {
  const project = initialState();
  project.cards = [
    { id: 'v', name: '潮汐', kind: 'video', x: 10, y: 10, src: 'blob:sea', duration: 12 },
    { id: 'a', name: '解说', kind: 'audio', x: 20, y: 10, src: 'blob:line', duration: 20 },
  ];
  project.sequence = [
    { id: 's', cardId: 'v', from: 3, duration: 4 },
    { id: 'silent', cardId: 'v', duration: 4, volume: 0 },
  ];
  project.sounds = [{ id: 'a', cardId: 'a', from: 1, length: 4, mode: 'mix', at: 6, volume: 1 }];
  return project;
}
function open(project = example()) {
  const commits: ProjectState[] = [];
  const editor = (next: ProjectState, active = true) => (
    <FilmTimeline
      project={next}
      active={active}
      update={fn => {
        commits.push(produce(commits.at(-1) ?? next, fn));
      }}
      config={defaults('ark')}
      toast={vi.fn()}
      onPreview={vi.fn()}
      onPlay={vi.fn()}
      onToCanvas={vi.fn()}
    />
  );
  const page = render(editor(project), { reactStrictMode: true });
  fireEvent.click(screen.getByRole('button', { name: '识别台词' }));
  return {
    commits,
    change: (next: ProjectState, active = true) => page.rerender(editor(next, active)),
  };
}

const dialog = () => within(screen.getByRole('dialog', { name: '识别台词' }));
const button = (name: string | RegExp) => dialog().getByRole('button', { name });

it('never reads a recording or invokes recognition until review is confirmed', async () => {
  open();
  await act(async () => {});
  expect(api.speechWav).not.toHaveBeenCalled();
  expect(api.heardLines).not.toHaveBeenCalled();
  expect(dialog().getByText(/豆包语音.*计费/)).toBeTruthy();
  expect(dialog().getAllByRole('checkbox')).toHaveLength(2);
  fireEvent.click(button('取消'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.speechWav).not.toHaveBeenCalled();
});

it('sends only the checked range, clipped at the end of the film, exactly once', async () => {
  const { commits } = open();
  fireEvent.click(dialog().getAllByRole('checkbox')[0]);
  const confirm = button('确认识别 1 段');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(api.speechWav).toHaveBeenCalledOnce();
  expect(api.speechWav.mock.calls[0][0]).toMatchObject({ id: 'sound-a', from: 1, length: 2 });
  expect(api.heardLines).toHaveBeenCalledOnce();
  expect(commits[0].subtitles).toMatchObject([{ text: '海上', at: 6 }]);
});

it('does not offer a request without a personal key', () => {
  api.voiceKey.mockReturnValue('');
  open();
  expect(dialog().getByText(/API 设置/)).toBeTruthy();
  expect(button(/确认识别/).hasAttribute('disabled')).toBe(true);
  expect(api.speechWav).not.toHaveBeenCalled();
});

it('stops on a provider error and retains the subtitles already paid for', async () => {
  const p = example();
  p.sequence.push({ id: 'last', cardId: 'v', duration: 1 });
  api.heardLines.mockResolvedValueOnce([cue]).mockRejectedValueOnce(new Error('service failed'));
  const { commits } = open(p);
  fireEvent.click(button(/确认识别/));
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(api.heardLines).toHaveBeenCalledTimes(2);
  expect(commits[0].subtitles).toHaveLength(1);
  expect(dialog().getByRole('status').textContent).toContain('已添加 1 条字幕');
});

it('cancels in flight and ignores late results after leaving the project', async () => {
  let finish!: (value: unknown) => void;
  api.heardLines.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const p = example();
  const { commits, change } = open(p);
  fireEvent.click(button(/确认识别/));
  await waitFor(() => expect(api.heardLines).toHaveBeenCalledOnce());
  change(p, false);
  expect(api.heardLines.mock.calls[0][1].aborted).toBe(true);
  await act(async () => finish([cue]));
  expect(api.speechWav).toHaveBeenCalledOnce();
  expect(commits).toEqual([]);
  expect(screen.queryByRole('dialog')).toBeNull();
  change(p);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('rejects a changed recording with the same card ID before sending it', async () => {
  let finish!: (value: unknown) => void;
  api.speechWav.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const p = example();
  const { commits, change } = open(p);
  fireEvent.click(button(/确认识别/));
  const next = produce(p, draft => {
    draft.cards[0].src = 'blob:different';
  });
  change(next);
  await act(async () => finish(new ArrayBuffer(100)));
  expect(api.heardLines).not.toHaveBeenCalled();
  expect(commits).toEqual([]);
  expect(dialog().getByRole('status').textContent).toContain('已变化');
});

it('keeps completed cues on stop and never starts a third request', async () => {
  const p = example();
  p.sequence.push({ id: 'last', cardId: 'v', duration: 1 });
  api.heardLines
    .mockResolvedValueOnce([cue])
    .mockImplementationOnce(
      (_, signal: AbortSignal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('stopped'))),
        ),
    );
  const { commits } = open(p);
  fireEvent.click(button(/确认识别/));
  await waitFor(() => expect(api.heardLines).toHaveBeenCalledTimes(2));
  fireEvent.click(button('停止识别'));
  await waitFor(() => expect(dialog().getByRole('status').textContent).toContain('已停止'));
  expect(api.speechWav).toHaveBeenCalledTimes(2);
  expect(commits[0].subtitles).toMatchObject([{ text: cue.text, at: 0 }]);
});

it('skips overlapping replacement ranges and clips cues to the approved source windows', async () => {
  const p = example();
  const clip = { ...p.sounds![0], volume: 0, mode: 'replace' as const, at: 1, length: 1.5 };
  p.sounds = [clip, { ...clip, id: 'b', at: 2, length: 1 }];
  api.heardLines.mockResolvedValue([
    { ...cue, at: -0.2, length: 6 },
    { ...cue, at: 5 },
  ]);
  const { commits } = open(p);
  fireEvent.click(button('确认识别 2 段'));
  await waitFor(() => expect(commits).toHaveLength(2));
  expect(api.speechWav.mock.calls.map(([p]) => p)).toMatchObject([
    { from: 3, length: 1 },
    { from: 6, length: 1 },
  ]);
  expect(commits[1].subtitles).toMatchObject([
    { at: 0, length: 1, follow: { shotId: 's', time: 3 } },
    { at: 3, length: 1, follow: { shotId: 's', time: 6 } },
  ]);
});

it('skips the prefix of a following voice before film zero', async () => {
  const p = example();
  p.sequence[0].volume = 0;
  p.sounds![0].follow = { shotId: 's', time: 1 };
  const { commits } = open(p);
  fireEvent.click(button('确认识别 1 段'));
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(api.speechWav.mock.calls[0][0]).toMatchObject({ from: 3, length: 2 });
  expect(commits[0].subtitles).toMatchObject([{ at: 0, follow: { shotId: 's', time: 3 } }]);
});

it('disables oversized cloud recordings and never describes unreadable audio as silence', async () => {
  const p = example();
  p.sequence[0].duration = 2000;
  p.cards[0].duration = 2100;
  api.speechWav.mockRejectedValueOnce(Error('cannot decode'));
  open(p);
  expect(dialog().getAllByRole('checkbox')[0].hasAttribute('disabled')).toBe(true);
  fireEvent.click(button('确认识别 1 段'));
  await waitFor(() => expect(dialog().getByRole('status').textContent).toContain('没有可读取'));
  expect(api.heardLines).not.toHaveBeenCalled();
});

it('distinguishes two source ranges mixed at the same timeline position', async () => {
  const p = example();
  p.sequence[0].volume = 0;
  p.cards[1].duration = 70;
  const clip = { ...p.sounds![0], from: 0, length: 2, at: 0 };
  p.sounds = [clip, { ...clip, id: 'b', from: 59.96 }];
  const { commits } = open(p);
  const first = dialog().getByRole('checkbox', { name: /素材 00:00\.000 – 00:02\.000/ });
  expect(dialog().getByRole('checkbox', { name: /素材 00:59\.960 – 01:01\.960/ })).toBeTruthy();
  fireEvent.click(first);
  fireEvent.click(button('确认识别 1 段'));
  await waitFor(() => expect(commits).toHaveLength(1));
  expect(api.speechWav).toHaveBeenCalledOnce();
  expect(api.speechWav.mock.calls[0][0]).toMatchObject({ id: 'sound-b', from: 59.96, length: 2 });
});

it('saves the first completed segment before leaving with the second in flight', async () => {
  let finish!: (value: unknown) => void;
  api.heardLines.mockResolvedValueOnce([cue]).mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const p = example();
  const { commits, change } = open(p);
  fireEvent.click(button(/确认识别/));
  await waitFor(() => expect(api.heardLines).toHaveBeenCalledTimes(2));
  change(p, false);
  await act(async () => finish([cue]));
  expect(api.heardLines.mock.calls[1][1].aborted).toBe(true);
  expect(commits).toHaveLength(1);
  expect(commits[0].subtitles).toMatchObject([{ text: cue.text, at: 0 }]);
});
