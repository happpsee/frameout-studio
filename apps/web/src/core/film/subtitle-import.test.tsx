import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { produce } from 'immer';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import { initialState } from '../project/project';
import SubtitleExchange from './SubtitleExchange';
import { fromSrt } from './srt';

afterEach(() => {
  cleanup();
  setLocale('zh-CN');
});
const header = '1\r\n00:00:00,100 --> 00:00:02,900\r\n';
const caption = header + '森林\r\n海岸';
const bytes = (s: string) => new TextEncoder().encode(s);
function file(data: Uint8Array) {
  return { arrayBuffer: async () => data.buffer, text: async () => new TextDecoder().decode(data) };
}
function open() {
  const project = initialState();
  project.subtitles = [{ text: '保留', id: 'existing', at: 1, length: 2 }];
  const saved = vi.fn();
  const { unmount } = render(
    <SubtitleExchange project={project} update={fn => saved(produce(project, fn))} />,
    { reactStrictMode: true },
  );
  const select = (input: object) =>
    fireEvent.change(screen.getByLabelText(/选择 SRT 字幕|Choose SRT file/), {
      target: { files: [input] },
    });
  return { saved, select, unmount };
}

it.each(['utf-8', 'utf-16le', 'utf-16be'])(
  'imports multiline %s captions once without replacing existing text',
  async encoding => {
    const raw = Buffer.from('\uFEFF' + caption, encoding === 'utf-8' ? 'utf8' : 'utf16le');
    if (encoding === 'utf-16be') raw.swap16();
    const { saved, select } = open();
    select(file(new Uint8Array(raw)));
    await screen.findByText(/已追加 1 条字幕/);
    expect(saved).toHaveBeenCalledOnce();
    expect(saved.mock.calls[0][0].subtitles).toMatchObject([
      { id: 'existing', text: '保留' },
      { text: '森林\n海岸', at: 0.1, length: 2.8 },
    ]);
  },
);

it('rejects corrupted bytes instead of saving replacement characters and allows retry', async () => {
  const { saved, select } = open();
  select(file(new Uint8Array([...bytes(header), 0xc3, 0x28])));
  expect((await screen.findByRole('status')).textContent).toMatch(/UTF-8/);
  expect(saved).not.toHaveBeenCalled();
  select(file(bytes(caption)));
  await screen.findByText(/已追加 1 条字幕/);
  expect(saved).toHaveBeenCalledOnce();
});

it('ignores a read completed after closing the subtitle panel', async () => {
  const { saved, unmount, select } = open();
  let finish!: () => void;
  const ready = new Promise<void>(resolve => {
    finish = resolve;
  });
  select({
    text: async () => {
      await ready;
      return caption;
    },
    arrayBuffer: async () => {
      await ready;
      return bytes(caption).buffer;
    },
  });
  unmount();
  await act(async () => finish());
  expect(saved).not.toHaveBeenCalled();
});

it('reports the problem in English and never commits a partial file', async () => {
  setLocale('en');
  const { saved, select } = open();
  select(file(bytes(caption + '\r\n\r\n2\r\ninvalid')));
  expect((await screen.findByRole('status')).textContent).toMatch(/SRT cue 2/);
  expect(saved).not.toHaveBeenCalled();
});

it('catches a missing blank separator without mistaking ordinary arrows for timestamps', () => {
  expect(() => fromSrt(caption + '\n2\n00:00:03,000 --> 00:00:04,000\n末尾')).toThrow(/空行/);
  expect(fromSrt(header + ' A --> B')[0].text).toBe('A --> B');
});
