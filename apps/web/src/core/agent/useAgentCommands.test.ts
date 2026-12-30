import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AIConfig, UpdateProject } from '../../types';
import { initialState } from '../project/project';
import * as bridge from './agent-bridge';
import { projectVersion } from './edit-project';
import { useAgentCommands } from './useAgentCommands';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('./video-check', () => {
  loaded();
  return { checkVideo: vi.fn() };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const projectRef = { current: initialState() };
  const update = vi.fn<UpdateProject>(edit => edit(projectRef.current));
  const registered = vi.spyOn(bridge, 'setAgentHandler');
  const opts = {
    active: true,
    projectId: 'one',
    projectRef,
    update,
    importFiles: async () => [],
    toast: vi.fn(),
    engine: null,
    config: () => ({}) as AIConfig,
  };
  const hook = renderHook(useAgentCommands, { initialProps: opts });
  const command = () => registered.mock.calls.at(-1)![0];
  const args = {
    version: projectVersion(projectRef.current),
    operations: [{ op: 'set_consistency', notes: '傍晚' }],
  };
  return { hook, opts, update, command, args };
}

it('signals readiness before loading command dependencies, then applies versioned edits once', async () => {
  const { opts, command, args, update, hook } = setup();
  await bridge.projectReady(opts.projectId);
  expect(loaded).not.toHaveBeenCalled();
  const toast = vi.fn();
  hook.rerender({ ...opts, toast });
  await command()('edit_project', args);
  expect(loaded).toHaveBeenCalledOnce();
  expect(opts.projectRef.current.consistency?.notes).toBe('傍晚');
  expect(toast).toHaveBeenCalledOnce();
  expect(opts.toast).not.toHaveBeenCalled();
  await expect(command()('edit_project', args)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  expect(update).toHaveBeenCalledOnce();
});

it.each(['switch', 'deactivate', 'close'])('drops a pending command on project %s', async mode => {
  const { opts, command, args, update, hook } = setup();
  const old = command();
  const run = old('edit_project', args);
  if (mode === 'close') hook.unmount();
  else
    hook.rerender(mode === 'switch' ? { ...opts, projectId: 'two' } : { ...opts, active: false });
  await expect(run).rejects.toMatchObject({ code: 'NO_PROJECT' });
  expect(update).not.toHaveBeenCalled();
  if (mode === 'switch') {
    await bridge.projectReady('two');
    await command()('edit_project', args);
    expect(update).toHaveBeenCalledOnce();
  }
});
