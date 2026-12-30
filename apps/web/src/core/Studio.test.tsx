// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Studio from './Studio';
import { initializeLocale, useLocale } from '../i18n';
import { initialState } from './project/project';
import { projectDataKeys } from './project/projects';
const TEST_PROJECT = 'test';
const STORAGE_KEY = projectDataKeys(TEST_PROJECT).project;

let frameId = 0;
const frames = new Map<number, FrameRequestCallback>();
function frame() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(fn => fn(performance.now()));
  });
}
function saveWorkspaceWithMedia() {
  const project = initialState();
  project.cards = ['穿过森林', '光落下的地方', '返航'].map((name, index) => ({
    id: `created-shot-${index}`,
    x: 170 + index * 310,
    y: 165,
    name,
    src: `https://media.example/shot-${index}.png`,
    kind: 'image',
    provider: 'ark',
  }));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
}
beforeEach(() => {
  localStorage.clear();
  initializeLocale();
  frames.clear();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++frameId, fn);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: this.classList.contains('fo-composer') ? 650 : 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
      toJSON: () => ({}),
    };
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (this.open) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    }
  };
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('React studio integration', () => {
  it('switches a populated workspace, including memoized cards and its timeline, without changing shot names', () => {
    saveWorkspaceWithMedia();
    function Workspace() {
      useLocale();
      return <Studio projectId={TEST_PROJECT} onClose={() => {}} />;
    }
    render(<Workspace />);
    const card = screen.getByRole('button', { name: '选择素材：穿过森林' });
    fireEvent.click(card);
    fireEvent.click(screen.getByRole('button', { name: '加入成片' }));
    const shot = screen.getByRole('button', { name: '镜头 1：穿过森林' });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to English' }));
    expect(screen.getByRole('button', { name: 'Select asset: 穿过森林' })).toBe(card);
    const film = screen.getByRole('region', { name: 'Film' });
    expect(within(film).getByText('1 shot · 00:04')).toBeTruthy();
    expect(within(film).getByRole('button', { name: 'Shot 1: 穿过森林' })).toBe(shot);
    expect(screen.getByRole('button', { name: 'Back up project' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '切换到简体中文' }));
    expect(screen.getByRole('button', { name: '选择素材：穿过森林' })).toBe(card);
    expect(screen.getByRole('button', { name: '镜头 1：穿过森林' })).toBe(shot);
    expect(screen.getByRole('button', { name: '备份项目' })).toBeTruthy();
  });
  it('opens an empty workspace with upload and real generation options, including after a saved demo preference', () => {
    localStorage.setItem('frameout-generation-mode', 'demo');
    render(
      <StrictMode>
        <Studio projectId="test" onClose={vi.fn()} />
      </StrictMode>,
    );
    frame();
    frame();
    expect(screen.queryAllByRole('button', { name: /^选择素材：/ })).toHaveLength(0);
    expect(screen.getByRole('button', { name: '添加本地素材' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成图片' })).toBeTruthy();
    // The web composer keeps the picture size next to the prompt.
    expect(screen.getByRole('combobox', { name: '图片尺寸' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('combobox', { name: '生成模式' }), { key: 'ArrowDown' });
    const modes = within(screen.getByRole('listbox', { name: '生成模式' }));
    expect(modes.getAllByRole('option')).toHaveLength(2);
    expect(modes.getByRole('option', { name: /图片/ })).toBeTruthy();
    expect(modes.getByRole('option', { name: /视频/ })).toBeTruthy();
  });
  it('reorders shots, removes them and restores removal with undo', () => {
    saveWorkspaceWithMedia();
    const { container } = render(<Studio projectId="test" onClose={vi.fn()} />);
    frame();
    frame();
    fireEvent.click(screen.getByRole('button', { name: '选择素材：穿过森林' }));
    fireEvent.click(screen.getByRole('button', { name: '加入成片' }));
    fireEvent.click(screen.getByRole('button', { name: '选择素材：光落下的地方' }));
    fireEvent.click(screen.getByRole('button', { name: '加入成片' }));
    const shots = () =>
      screen
        .getAllByRole('button', { name: /^镜头 \d：/ })
        .map(item => item.getAttribute('aria-label'));
    expect(shots()).toEqual(['镜头 1：穿过森林', '镜头 2：光落下的地方']);
    // Pick the second shot and move it forward from the timeline's settings.
    fireEvent.pointerDown(screen.getByRole('button', { name: '镜头 2：光落下的地方' }));
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByRole('button', { name: '镜头前移' }));
    expect(shots()).toEqual(['镜头 1：光落下的地方', '镜头 2：穿过森林']);
    fireEvent.click(screen.getByRole('button', { name: '从成片移除' }));
    expect(shots()).toEqual(['镜头 1：穿过森林']);
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(shots()).toEqual(['镜头 1：光落下的地方', '镜头 2：穿过森林']);
    expect(container.querySelector('.fo-film-timeline')).toBeTruthy();
  });
  it('sends a first generation without a key to the API settings and keeps the prompt', () => {
    render(<Studio projectId="test" onClose={vi.fn()} />);
    frame();
    frame();
    expect(screen.getByRole('button', { name: '连接生成服务' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: '让想法，先有一个画面。' }), {
      target: { value: '雨夜街头回头的女孩' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    expect(screen.getByRole('dialog', { name: '连接你的生成服务' })).toBeTruthy();
    expect(screen.getByText(/先连接一个生成服务。提示词已保留/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('API Key'));
    fireEvent.change(screen.getByLabelText('API Key'), {
      target: { value: 'fixture-in-memory-only' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^保存配置/ }));
    expect(screen.queryByRole('button', { name: '连接生成服务' })).toBeNull();
    expect(screen.getByText('已连接，提示词还在，点生成即可')).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: '让想法，先有一个画面。' }) as HTMLTextAreaElement)
        .value,
    ).toBe('雨夜街头回头的女孩');
  });
  it('opens the final cut export with the playable shots and explains a missing encoder', () => {
    const project = initialState();
    project.cards = [
      {
        id: 'ready',
        x: 0,
        y: 0,
        name: '雨夜',
        kind: 'image',
        src: 'https://media.example/ready.png',
        provider: 'ark',
      },
      { id: 'lost', x: 300, y: 0, name: '丢失', kind: 'image', src: '', mediaId: 'media-gone' },
    ];
    project.sequence = [
      { id: 's1', cardId: 'ready', duration: 4 },
      { id: 's2', cardId: 'lost', duration: 3 },
    ];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    render(<Studio projectId="test" onClose={vi.fn()} />);
    frame();
    frame();
    fireEvent.click(screen.getByRole('button', { name: '导出成片' }));
    const dialog = screen.getByRole('dialog', { name: '导出成片' });
    expect(within(dialog).getByText(/1 个镜头 · 00:04/)).toBeTruthy();
    expect(within(dialog).getByText('另有 1 个镜头素材缺失或未完成，已跳过')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toContain('不支持视频编码');
    expect(
      (within(dialog).getByRole('button', { name: /开始导出/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭导出' }));
    expect(screen.queryByRole('dialog', { name: '导出成片' })).toBeNull();
  });
});

it('explains how to reach a sound added to an empty film and makes it available with the first shot', () => {
  const project = initialState();
  project.cards = [
    {
      id: 'clip',
      name: '港口',
      src: '/assets/port.mp4',
      kind: 'video',
      x: 170,
      y: 165,
      duration: 3,
    },
  ];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
  render(<Studio projectId={TEST_PROJECT} onClose={vi.fn()} />);
  frame();
  frame();
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('选择素材：港口');
  click('加入音轨');
  expect(screen.getByText('声音已加入。添加第一个镜头后，可在音乐轨上调整。')).toBeTruthy();
  click('加入成片');
  expect(within(screen.getByLabelText('音乐轨')).getByText('港口')).toBeTruthy();
});
