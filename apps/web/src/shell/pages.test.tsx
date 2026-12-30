import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { deferredPage } from './pages';

afterEach(cleanup);

it('shares a pending load, allows retry and keeps the mounted editor alive', async () => {
  const editor = {
    default: ({ active }: { active?: boolean }) => <input aria-label="提示词" hidden={!active} />,
  };
  let fail!: () => void;
  const load = vi
    .fn(async () => editor)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
  const { Page, preload } = deferredPage(load);
  const pending = preload();
  const tree = (active: boolean) => (
    <StrictMode>
      <Page active={active} />
    </StrictMode>
  );
  const view = render(tree(true));
  expect(screen.getByRole('status')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => {
    fail();
    await pending;
  });
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  const input = await screen.findByLabelText<HTMLInputElement>('提示词');
  input.value = '留在内存';
  view.rerender(tree(false));
  expect(input.hidden).toBe(true);
  view.rerender(tree(true));
  expect(screen.getByLabelText<HTMLInputElement>('提示词').value).toBe('留在内存');
  expect(load).toHaveBeenCalledTimes(2);
});

it('a late import after navigating away cannot cover the foreground page', async () => {
  const editor = { default: () => <h1>画布</h1> };
  let done!: (value: typeof editor) => void;
  const { Page, preload } = deferredPage(
    () =>
      new Promise<typeof editor>(resolve => {
        done = resolve;
      }),
  );
  const view = render(<Page active />);
  const pending = preload();
  view.rerender(<Page active={false} />);
  await act(async () => {
    done(editor);
    await pending;
  });
  expect(view.container.textContent).toBe('');
  view.rerender(<Page active />);
  expect(await screen.findByText('画布')).toBeTruthy();
});

it('retries a failed stylesheet at the same asset URL before presenting the page', async () => {
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/custom-base/assets/Studio-test.css';
  const load = vi
    .fn(async () => ({ default: () => <h1>画布</h1> }))
    .mockImplementationOnce(async () => {
      document.head.append(style);
      style.dispatchEvent(new Event('error'));
      throw new Error('stylesheet unavailable');
    });
  const { Page } = deferredPage(load);
  render(<Page />);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  const retry = document.querySelector<HTMLLinkElement>(
    'link[href="/custom-base/assets/Studio-test.css"]',
  )!;
  expect(retry).not.toBe(style);
  expect(screen.queryByText('画布')).toBeNull();
  fireEvent.load(retry);
  expect(await screen.findByText('画布')).toBeTruthy();
  retry.remove();
});

it.each([true, false])(
  'a second open recovers a failed page without pressing Retry (visible: %s)',
  async visible => {
    const load = vi
      .fn(async () => ({ default: () => <h1>恢复画布</h1> }))
      .mockRejectedValueOnce(new Error('offline'));
    const { Page, preload } = deferredPage(load);
    const view = render(<Page active />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    if (!visible) view.rerender(<Page active={false} />);
    // The agent may reopen the same URL. A user can also reopen from the lobby, where the
    // same Page instance is kept hidden while the project files and editor code are loading.
    await act(async () => {
      await preload();
    });
    if (!visible) {
      expect(view.container.textContent).toBe('');
      view.rerender(<Page active />);
    }
    expect(screen.queryByText('恢复画布')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  },
);

it('offers an explicit reload only after repeated failures, never automatically', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  try {
    const load = vi
      .fn(async () => ({ default: () => <h1>画布</h1> }))
      .mockRejectedValue(new Error('cached module failure'));
    const { Page } = deferredPage(load);
    render(<Page />);
    const retry = await screen.findByRole('button', { name: '重试' });
    expect(screen.queryByRole('button', { name: '刷新页面' })).toBeNull();
    fireEvent.click(retry);
    const refresh = await screen.findByRole('button', { name: '刷新页面' });
    expect(screen.getByRole('alert').textContent).toContain('未保存');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(refresh);
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('repairs a shared stylesheet even when the next request is for the other page', async () => {
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/custom-base/assets/shared.css';
  const studio = deferredPage(async () => {
    document.head.append(style);
    style.dispatchEvent(new Event('error'));
    throw new Error('shared style unavailable');
  });
  await studio.preload();
  const lobby = deferredPage(async () => ({ default: () => <h1>项目大厅</h1> }));
  render(<lobby.Page />);
  const retry = document.querySelector<HTMLLinkElement>(
    'link[href="/custom-base/assets/shared.css"]',
  )!;
  expect(retry).not.toBe(style);
  expect(screen.queryByText('项目大厅')).toBeNull();
  fireEvent.load(retry);
  expect(await screen.findByText('项目大厅')).toBeTruthy();
  retry.remove();
});

it('can open the lobby during an editor-only stylesheet retry', async () => {
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/custom-base/assets/Studio-late.css';
  const editor = deferredPage(
    vi
      .fn(async () => ({ default: () => <h1>画布</h1> }))
      .mockImplementationOnce(async () => {
        document.head.append(style);
        style.dispatchEvent(new Event('error'));
        throw new Error('stylesheet unavailable');
      }),
    'Studio',
  );
  await editor.preload();
  const retry = editor.preload();
  const link = document.querySelector<HTMLLinkElement>(
    'link[href="/custom-base/assets/Studio-late.css"]',
  )!;
  const lobby = deferredPage(async () => ({ default: () => <h1>项目大厅</h1> }), 'Lobby');
  try {
    render(<lobby.Page />);
    expect(await screen.findByText('项目大厅')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '返回项目列表' })).toBeNull();
    expect(link).not.toBe(style);
  } finally {
    fireEvent.load(link);
    await retry;
    link.remove();
  }
});
