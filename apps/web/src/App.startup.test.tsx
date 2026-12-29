import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import { createProject } from './core/project/projects';

const loaded = vi.hoisted(() => ({ studio: 0, lobby: 0 }));
vi.mock('./shell/landing/Landing', () => ({ default: () => <h1>产品介绍</h1> }));
vi.mock('./core/Studio', () => {
  loaded.studio++;
  return {
    default: ({
      projectId,
      onClose,
      active,
    }: {
      projectId: string;
      onClose: () => void;
      active: boolean;
    }) => (
      <button hidden={!active} onClick={onClose}>
        返回 {projectId}
      </button>
    ),
  };
});
vi.mock('./shell/lobby/Lobby', () => {
  loaded.lobby++;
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
  const back = await screen.findByRole('button', { name: '返回 ' + project.id });
  expect(loaded.studio).toBe(1);
  expect(loaded.lobby).toBe(0);
  await act(async () => fireEvent.click(back));
  expect(await screen.findByText('项目大厅')).toBeTruthy();
  expect(loaded.lobby).toBe(1);
  expect(back.isConnected && back.hidden).toBe(true);
});
