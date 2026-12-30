import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import { createProject, projectDataKeys } from './core/project/projects';
import { initialState } from './core/project/project';
import type { ProjectState } from './types';

const loaded = vi.hoisted(() => {
  function signal() {
    let notify!: () => void;
    const ready = new Promise<void>(resolve => {
      notify = resolve;
    });
    return { ready, notify };
  }
  return { studio: 0, lobby: 0, downloading: signal(), resume: signal(), lobbyReady: signal() };
});
vi.mock('./shell/landing/Landing', () => ({ default: () => <h1>产品介绍</h1> }));
vi.mock('./core/Studio', async () => {
  loaded.studio++;
  loaded.downloading.notify();
  await loaded.resume.ready;
  return {
    default: ({
      projectId,
      loaded,
      onClose,
      active,
    }: {
      projectId: string;
      loaded: ProjectState;
      onClose: () => void;
      active: boolean;
    }) => (
      <button hidden={!active} onClick={onClose} data-camera={loaded.camera.x}>
        返回 {projectId}
      </button>
    ),
  };
});
vi.mock('./shell/lobby/Lobby', () => {
  loaded.lobby++;
  loaded.lobbyReady.notify();
  return { default: () => <h1>项目大厅</h1> };
});

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('does not import either page on the intro, and a studio deep link skips the lobby', async () => {
  vi.stubGlobal('scrollTo', () => {});
  const intro = render(<App />);
  expect(screen.getByText('产品介绍')).toBeTruthy();
  expect(loaded.lobby).toBe(0);
  expect(loaded.studio).toBe(0);
  intro.unmount();

  const project = createProject('冬日');
  history.replaceState(null, '', '/#/studio/' + project.id);
  render(<App />);
  await loaded.downloading.ready;
  expect(screen.getByRole('status').textContent).toContain('正在加载');
  // Another tab saves while the editor download is still pending.
  const latest = initialState();
  latest.camera.x = 743;
  localStorage.setItem(projectDataKeys(project.id).project, JSON.stringify(latest));
  await act(async () => loaded.resume.notify());
  const back = await screen.findByRole('button', { name: '返回 ' + project.id });
  expect(loaded.studio).toBe(1);
  expect(back.dataset.camera).toBe('743');
  expect(loaded.lobby).toBe(0);
  await act(async () => fireEvent.click(back));
  await act(() => loaded.lobbyReady.ready);
  expect(await screen.findByText('项目大厅')).toBeTruthy();
  expect(loaded.lobby).toBe(1);
  expect(back.isConnected && back.hidden).toBe(true);
});
