import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initialState } from '../project/project';
import { downloadFile } from '../../ui/download-file';
import FilmDeliveryDialog from './FilmDeliveryDialog';
import { fromSrt } from './srt';

vi.mock('../../ui/download-file', () => ({ downloadFile: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(cleanup);

function projectWithGap() {
  const project = initialState();
  project.title = '海岸';
  project.cards = [{ id: 'port', kind: 'video', name: '港口', x: 0, y: 0, src: 'blob:port' }];
  project.sequence = [
    { id: 'missing', cardId: 'lost', duration: 4 },
    { id: 'return', cardId: 'port', duration: 3, from: 1.5 },
  ];
  project.subtitles = [
    { id: '1', text: '风起', at: 0.25, length: 1, follow: { shotId: 'missing', time: 0.25 } },
    { id: '2', text: '归来', at: 4.5, length: 1, follow: { shotId: 'return', time: 2 } },
    { id: '3', text: '落幕', at: 2.75, length: 1 },
  ];
  return project;
}

function open(project = projectWithGap()) {
  const update = vi.fn();
  render(<FilmDeliveryDialog project={project} update={update} shotId="" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '字幕' }));
  return update;
}

async function download(label: string) {
  fireEvent.click(screen.getByRole('button', { name: label }));
  const [blob, name] = vi.mocked(downloadFile).mock.calls.at(-1)!;
  expect(name).toMatch(/^海岸-.+\.srt$/);
  const reader = new FileReader();
  const content = await new Promise<string>(resolve => {
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
  return fromSrt(content);
}

it('aligns standalone SRT to playable shots, clipping absolute cues and keeping a full timeline copy available', async () => {
  const update = open();
  expect(await download('导出 SRT')).toEqual([
    { text: '归来', at: 0.5, length: 1 },
    { text: '落幕', at: 2.75, length: 0.25 },
  ]);
  expect(screen.getByText(/跳过 1 个镜头/)).toBeTruthy();
  expect(await download('导出完整时间线 SRT')).toEqual([
    { text: '风起', at: 0.25, length: 1 },
    { text: '落幕', at: 2.75, length: 1 },
    { text: '归来', at: 4.5, length: 1 },
  ]);
  expect(vi.mocked(downloadFile).mock.calls[0][1]).not.toEqual(
    vi.mocked(downloadFile).mock.calls[1][1],
  );
  expect(update).not.toHaveBeenCalled();
});

it('does not download an empty film file when every shot is unavailable', async () => {
  open({ ...projectWithGap(), cards: [] });
  fireEvent.click(screen.getByRole('button', { name: '导出 SRT' }));
  expect(downloadFile).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain('成片范围内没有字幕');
  expect(await download('导出完整时间线 SRT')).toHaveLength(3);
});

it('keeps one export option when all shots are available', async () => {
  const project = projectWithGap();
  project.cards.push({ ...project.cards[0], id: 'lost' });
  open(project);
  expect(screen.queryByText(/完整时间线/)).toBeNull();
  expect(await download('导出 SRT')).toHaveLength(3);
});
