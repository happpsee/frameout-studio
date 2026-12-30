import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaults } from '../../shell/settings/preferences';
import { initialState } from '../project/project';
import { speechWav } from './speech-media';
import FilmTimeline from './FilmTimeline';

vi.mock('./speech-media', async original => ({
  ...(await original<object>()),
  speechWav: vi.fn(),
}));
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function edit() {
  const update = vi.fn();
  const project = initialState();
  project.cards = [
    { id: 'v', kind: 'video', name: '海岸', src: 'blob:movie', x: 0, y: 0, duration: 4 },
  ];
  project.sequence = [{ id: 's', cardId: 'v', duration: 4 }];
  const view = (active: boolean) => (
    <FilmTimeline
      active={active}
      project={project}
      update={update}
      config={defaults('ark')}
      toast={vi.fn()}
      onPlay={vi.fn()}
      onPreview={vi.fn()}
      onImportNarration={vi.fn()}
      onToCanvas={vi.fn()}
    />
  );
  const editor = render(view(true), { reactStrictMode: true });
  click('声音与交付');
  return {
    update,
    leave: () => editor.rerender(view(false)),
    back: () => editor.rerender(view(true)),
  };
}

it.each([true, false])(
  'releases the microphone on leaving, including delayed permission (pending=%s)',
  async pending => {
    const stop = vi.fn();
    const begin = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    let allow!: () => void;
    const ready = new Promise<void>(resolve => {
      allow = resolve;
    });
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), {
        mediaDevices: { getUserMedia: () => ready.then(() => stream) },
      }),
    );
    vi.stubGlobal(
      'MediaRecorder',
      class {
        stream = stream;
        start = begin;
        state = 'recording';
        stop = vi.fn();
      },
    );
    const { leave, back } = edit();
    click('镜头旁白');
    click('用麦克风录旁白');
    if (pending) leave();
    await act(async () => allow());
    expect(begin).toHaveBeenCalledTimes(pending ? 0 : 1);
    if (!pending) leave();
    expect(stop).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    back();
    expect(screen.queryByRole('dialog')).toBeNull();
  },
);

async function transcribing() {
  const speech = {
    capabilities: async () => ({ voices: [], whisper: true, model: 'test.bin' }),
    transcribe: vi.fn(),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal('frameoutDesktop', { speech });
  const view = edit();
  click('字幕');
  await screen.findByRole('button', { name: '将录音转成字幕' });
  return { ...view, speech };
}

it.each(['cancel', 'leave'])('aborts media reads before Whisper starts on %s', async action => {
  const { speech, leave, update } = await transcribing();
  let finish!: (wav: ArrayBuffer) => void;
  vi.mocked(speechWav).mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  click('将录音转成字幕');
  const signal = vi.mocked(speechWav).mock.calls[0][1];
  if (action === 'cancel') click('取消转写');
  else leave();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish(new ArrayBuffer(100)));
  expect(speech.transcribe).not.toHaveBeenCalled();
  expect(speech.cancel).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  if (action === 'cancel') expect(screen.getByText('已取消转写')).toBeTruthy();
});

it('cancels the active desktop job once and ignores the result after leaving', async () => {
  const { speech, leave, update } = await transcribing();
  vi.mocked(speechWav).mockResolvedValue(new ArrayBuffer(100));
  let finish!: (value: string) => void;
  speech.transcribe.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  click('将录音转成字幕');
  await waitFor(() => expect(speech.transcribe).toHaveBeenCalledOnce());
  leave();
  await act(async () => finish('1\n00:00:00,000 --> 00:00:01,000\n风起'));
  expect(speech.cancel).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
});
