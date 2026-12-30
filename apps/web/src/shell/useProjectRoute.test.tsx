import { act, cleanup, renderHook } from '@testing-library/react';
import { HashRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProject, lastOpenedProjectId } from '../core/project/projects';
import { useProjectRoute } from './useProjectRoute';

vi.mock('./pages', () => ({
  preloadLobby: async () => {},
  preloadStudio: async () => {},
  useStudioReady: () => true,
}));

function motion(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes(reduced ? ': reduce)' : ': no-preference)'),
  }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  motion(false);
  history.replaceState(null, '', '/#/projects');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

function lobby() {
  const a = createProject('冬日').id;
  const b = createProject('夏夜').id;
  const { result } = renderHook(() => useProjectRoute(false), {
    wrapper: HashRouter,
    reactStrictMode: true,
  });
  return { a, b, result };
}

it('honors browser Back even when a queued transition expires before React renders the new URL', async () => {
  const { a, b, result } = lobby();
  act(() => result.current.openProject(b));
  expect(result.current.phase).toBe('cover');
  await act(async () => {
    vi.advanceTimersByTime(799);
    history.replaceState({ idx: 0, key: 'back' }, '', '/#/studio/' + a);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    vi.advanceTimersByTime(1);
  });
  expect(location.hash).toBe('#/studio/' + a);
  expect(result.current.kept?.id).toBe(a);
  expect(result.current.phase).toBe('idle');
  expect(lastOpenedProjectId()).toBe(a);
  // A fresh navigation still works after cancelling the old timer.
  act(() => result.current.openProject(b));
  await act(async () => {
    vi.advanceTimersByTime(800);
  });
  expect(result.current.kept?.id).toBe(b);
});

it('uses the latest destination at the original deadline and finishes uncovering normally', async () => {
  const { a, b, result } = lobby();
  act(() => result.current.openProject(a));
  act(() => void vi.advanceTimersByTime(400));
  act(() => result.current.openProject(b));
  act(() => void vi.advanceTimersByTime(399));
  expect(location.hash).toBe('#/projects');
  expect(result.current.phase).toBe('cover');
  await act(async () => {
    vi.advanceTimersByTime(1);
  });
  expect(location.hash).toBe('#/studio/' + b);
  expect(result.current.kept?.id).toBe(b);
  expect(result.current.phase).toBe('uncover');
  act(() => void vi.advanceTimersByTime(840));
  expect(result.current.phase).toBe('idle');
});

it.each([false, true])(
  'opens immediately with reduced motion (already covering: %s)',
  async covering => {
    const { a, b, result } = lobby();
    if (covering) act(() => result.current.openProject(a));
    motion(true);
    await act(async () => result.current.openProject(b));
    expect(result.current.kept?.id).toBe(b);
    await act(async () => {
      vi.advanceTimersByTime(1800);
    });
    expect(location.hash).toBe('#/studio/' + b);
    expect(result.current.phase).toBe('idle');
  },
);
