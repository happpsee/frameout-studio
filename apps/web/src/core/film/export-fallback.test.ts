import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { exportSequence } from './export-video';

const encoder = vi.hoisted(() => ({
  start: vi.fn(),
  add: vi.fn(),
  cancel: vi.fn(async () => {}),
  finalize: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock('./export-support', () => ({ exportSupported: () => true }));
vi.mock('./export-audio', () => ({
  probeClipSound: () => ({ sound: 'none', track: null }),
  SequenceAudio: { attach: () => ({ kind: 'none' }) },
}));
vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  QUALITY_HIGH: 1,
  getFirstEncodableVideoCodec: () => 'avc',
  BlobSource: class {},
  BufferTarget: class {},
  Mp4OutputFormat: class {},
  Input: class {
    getPrimaryVideoTrack = () => ({ canDecode: () => false });
    computeDuration = () => 1;
    dispose = encoder.dispose;
  },
  CanvasSource: class {
    add = encoder.add;
  },
  Output: class {
    target = { buffer: new ArrayBuffer(1) };
    addVideoTrack() {}
    start = encoder.start;
    cancel = encoder.cancel;
    finalize = encoder.finalize;
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  encoder.add.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, blob: async () => new Blob() })),
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:fallback');
      static revokeObjectURL = vi.fn();
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture() {
  const video = document.createElement('video');
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 360 } });
  const load = vi.spyOn(video, 'load').mockImplementation(() => {});
  const listen = vi.spyOn(video, 'addEventListener');
  const unlisten = vi.spyOn(video, 'removeEventListener');
  const dispatch = vi.spyOn(video, 'dispatchEvent');
  const canvas = document.createElement('canvas');
  const drawImage = vi.fn();
  Object.defineProperty(canvas, 'getContext', { value: () => ({ fillRect: vi.fn(), drawImage }) });
  vi.spyOn(document, 'createElement').mockImplementation(tag => (tag === 'video' ? video : canvas));
  const controller = new AbortController();
  const { signal } = controller;
  const onAbort = vi.spyOn(signal, 'addEventListener');
  const offAbort = vi.spyOn(signal, 'removeEventListener');
  const card = { id: 'v', x: 0, y: 0, kind: 'video' as const, name: '海边', src: 'blob:clip' };
  const start = (from = 0.25) =>
    exportSequence([{ card, duration: 2, from, volume: 1, fadeIn: 0, fadeOut: 0 }], {
      width: 640,
      height: 360,
      fps: 2,
      signal,
    }).then(
      () => 'done',
      (error: Error) => error,
    );
  const checkCleanup = () => {
    for (const [type, callback, options] of listen.mock.calls) {
      if (
        typeof options === 'object' &&
        options.once &&
        dispatch.mock.calls.some(([event]) => event.type === type)
      )
        continue;
      expect(unlisten).toHaveBeenCalledWith(type, callback);
    }
    for (const [type, callback] of onAbort.mock.calls)
      expect(offAbort).toHaveBeenCalledWith(type, callback);
    expect(vi.getTimerCount()).toBe(0);
    expect(video.hasAttribute('src')).toBe(false);
    expect(load).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:fallback');
    expect(encoder.dispose).toHaveBeenCalledOnce();
  };
  return { video, controller, start, checkCleanup, drawImage };
}

// Check for a stalled task without letting the test itself hang.
async function result(task: Promise<unknown>, ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([task, Promise.resolve('still waiting')]);
}

async function stall(stage: 'loadeddata' | 'seeked') {
  const setup = fixture();
  const task = setup.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(setup.video.src).toBe('blob:fallback');
  if (stage === 'seeked') {
    setup.video.dispatchEvent(new Event('loadeddata'));
    await vi.advanceTimersByTimeAsync(0);
    expect(setup.video.currentTime).toBe(0.25);
  }
  return { ...setup, task };
}

it('does not start work with an already cancelled signal', async () => {
  const { controller, start } = fixture();
  controller.abort();
  expect(await result(start())).toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it('does not open a video after cancellation during encoder startup', async () => {
  const { controller, start } = fixture();
  encoder.start.mockImplementationOnce(() => controller.abort());
  expect(await result(start())).toMatchObject({ name: 'AbortError' });
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(encoder.dispose).toHaveBeenCalledOnce();
  expect(encoder.cancel).toHaveBeenCalledOnce();
});

for (const stage of ['loadeddata', 'seeked'] as const) {
  it('cancels immediately during ' + stage + ' and ignores late events', async () => {
    const { controller, video, task, checkCleanup } = await stall(stage);
    controller.abort();
    expect(await result(task)).toMatchObject({ name: 'AbortError', message: '已取消导出' });
    video.dispatchEvent(new Event(stage));
    expect(encoder.cancel).toHaveBeenCalledOnce();
    expect(encoder.add).not.toHaveBeenCalled();
    checkCleanup();
  });

  it('times out a stalled ' + stage + ' and releases the decoder', async () => {
    const { task, checkCleanup } = await stall(stage);
    expect(await result(task, 15000)).toMatchObject({
      name: 'ExportError',
      message: expect.stringContaining('超时'),
    });
    expect(encoder.cancel).toHaveBeenCalledOnce();
    checkCleanup();
  });
}

it.each(['abort', 'error'])('handles a media %s as a decoder failure', async type => {
  const { video, task, checkCleanup } = await stall('seeked');
  video.dispatchEvent(new Event(type));
  const failure = await result(task);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toHaveProperty('name', 'AbortError');
  expect(encoder.cancel).toHaveBeenCalledOnce();
  checkCleanup();
});

it('stops if cancellation arrives as the last frame is handed to the encoder', async () => {
  const { controller, video, start, checkCleanup } = fixture();
  const task = start(0);
  await vi.advanceTimersByTimeAsync(0);
  encoder.add.mockImplementation(() => {
    if (encoder.add.mock.calls.length === 4) controller.abort();
  });
  video.dispatchEvent(new Event('loadeddata'));
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(0);
    video.dispatchEvent(new Event('seeked'));
  }
  expect(await result(task)).toMatchObject({ name: 'AbortError' });
  expect(encoder.finalize).not.toHaveBeenCalled();
  checkCleanup();
});

it('cleans up when the browser throws while starting a seek', async () => {
  const { video, task, checkCleanup } = await stall('loadeddata');
  Object.defineProperty(video, 'currentTime', {
    get: () => 0,
    set: () => {
      throw new Error('No seek');
    },
  });
  video.dispatchEvent(new Event('loadeddata'));
  expect(await result(task)).toBeInstanceOf(Error);
  checkCleanup();
});

it('uses the loaded frame, seeks up to the last millisecond and holds it', async () => {
  const { video, start, checkCleanup, drawImage } = fixture();
  const task = start(0);
  await vi.advanceTimersByTimeAsync(0);
  video.dispatchEvent(new Event('loadeddata'));
  for (const time of [0.5, 0.999]) {
    await vi.advanceTimersByTimeAsync(0);
    expect(video.currentTime).toBeCloseTo(time);
    video.dispatchEvent(new Event('seeked'));
  }
  expect(await result(task)).toBe('done');
  expect(drawImage).toHaveBeenCalledTimes(4);
  expect(encoder.add).toHaveBeenCalledTimes(4);
  expect(encoder.finalize).toHaveBeenCalledOnce();
  expect(encoder.cancel).not.toHaveBeenCalled();
  checkCleanup();
});
