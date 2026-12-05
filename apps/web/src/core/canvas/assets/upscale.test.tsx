// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Card } from '../../../types';
import UpscaleDialog from './UpscaleDialog';
import { upscaleInput } from './upscale-image';

vi.mock('./upscale-image', () => ({ upscaleInput: vi.fn() }));
const cards: Card[] = ['港口', '列车'].map((name, i) => ({
  id: String(i),
  x: 0,
  y: 0,
  kind: 'image',
  src: 'blob:' + i,
  name,
}));
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.mocked(upscaleInput).mockResolvedValue(new ArrayBuffer(8));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('waits for an explicit connection and image selection, imports successes and retries only unfinished cards', async () => {
  const service = {
    models: vi.fn().mockResolvedValue(['X4.pth']),
    run: vi
      .fn()
      .mockResolvedValueOnce(new ArrayBuffer(20))
      .mockRejectedValueOnce(new Error('任务中断'))
      .mockResolvedValueOnce(new ArrayBuffer(20)),
    stop: vi.fn(),
  };
  const importFiles = vi.fn().mockResolvedValue(['new']);
  render(
    <UpscaleDialog
      cards={cards}
      service={service}
      selected={cards[0]}
      importFiles={importFiles}
      onClose={() => {}}
    />,
  );
  expect(service.models).not.toHaveBeenCalled();
  expect(service.run).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('本机 ComfyUI 端口'), { target: { value: '48188' } });
  fireEvent.click(screen.getByText('读取本机模型'));
  await screen.findByRole('option', { name: 'X4.pth' });
  fireEvent.click(screen.getByText('全选图片'));
  fireEvent.click(screen.getByRole('button', { name: /开始超分（2/ }));
  await screen.findByText('本次成功导入 1 / 2 张。');
  expect(service.run.mock.calls[0].slice(0, 2)).toEqual([48188, 'X4.pth']);
  expect(importFiles.mock.calls[0][0][0].name).toBe('港口 · 超分.png');
  fireEvent.click(screen.getByRole('button', { name: /开始超分（1/ }));
  await screen.findByText('本次成功导入 1 / 1 张。');
  expect(importFiles.mock.calls[1][0][0].name).toBe('列车 · 超分.png');
  expect(service.run).toHaveBeenCalledTimes(3);
});
it('explains an empty model folder without enabling submission', async () => {
  const service = { models: vi.fn().mockResolvedValue([]), run: vi.fn(), stop: vi.fn() };
  render(
    <UpscaleDialog
      cards={cards}
      service={service}
      selected={cards[0]}
      importFiles={vi.fn()}
      onClose={() => {}}
    />,
  );
  fireEvent.click(screen.getByText('读取本机模型'));
  await screen.findByText(/该实例没有超分权重/);
  expect(screen.getByRole('button', { name: /开始超分/ }).hasAttribute('disabled')).toBe(true);
  expect(service.run).not.toHaveBeenCalled();
});
it('stops the local wait and leaves the remaining batch unsubmitted', async () => {
  let abort!: (error: Error) => void;
  const service = {
    models: vi.fn().mockResolvedValue(['local.pth']),
    run: vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          abort = reject;
        }),
    ),
    stop: vi.fn().mockImplementation(async () => {
      abort(new Error('已停止'));
    }),
  };
  const importFiles = vi.fn();
  render(
    <UpscaleDialog cards={cards} service={service} importFiles={importFiles} onClose={() => {}} />,
  );
  fireEvent.click(screen.getByText('读取本机模型'));
  await screen.findByRole('option', { name: 'local.pth' });
  fireEvent.click(screen.getByText('全选图片'));
  fireEvent.click(screen.getByRole('button', { name: /开始超分（2/ }));
  await vi.waitFor(() => expect(service.run).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止处理' }));
  await screen.findByText(/已停止后续处理/);
  expect(service.stop).toHaveBeenCalledWith(service.run.mock.calls[0][2]);
  expect(service.run).toHaveBeenCalledTimes(1);
  expect(importFiles).not.toHaveBeenCalled();
});
it('imports a video result as MP4 and keeps image processing available when video nodes are absent', async () => {
  const clip: Card = { ...cards[0], id: 'video', name: '短片', kind: 'video' };
  const service = {
    models: vi.fn().mockResolvedValue(['m']),
    run: vi.fn(),
    runVideo: vi.fn().mockResolvedValue(new ArrayBuffer(10)),
    checkVideo: vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('缺少 SaveVideo')),
    stop: vi.fn(),
  };
  const imports = vi.fn().mockResolvedValue(['new']);
  const props = {
    cards: [cards[0], clip],
    service,
    selected: clip,
    importFiles: imports,
    onClose: () => {},
  };
  render(<UpscaleDialog {...props} />);
  fireEvent.click(screen.getByText('读取本机模型'));
  await screen.findByRole('checkbox', { name: '短片' });
  fireEvent.click(screen.getByRole('button', { name: /开始超分（1/ }));
  await screen.findByText('本次成功导入 1 / 1 个。');
  expect(imports.mock.calls[0][0][0]).toMatchObject({ type: 'video/mp4', name: '短片 · 超分.mp4' });
  expect(service.run).not.toHaveBeenCalled();
  cleanup();
  render(<UpscaleDialog {...props} selected={cards[0]} />);
  fireEvent.click(screen.getByText('读取本机模型'));
  await screen.findByText('缺少 SaveVideo');
  expect(screen.queryByRole('checkbox', { name: '短片' })).toBeNull();
  expect(screen.getByRole('button', { name: /开始超分（1/ }).hasAttribute('disabled')).toBe(false);
});
