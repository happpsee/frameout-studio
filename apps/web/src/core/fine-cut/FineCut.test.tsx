import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectState, UpdateProject } from '../../types';
import { initialState } from '../project/project';
import FineCut from './FineCut';

const sdk = vi.hoisted(() => ({
  create: vi.fn(),
  open: vi.fn(),
  ready: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
  uploader: vi.fn(),
  upload: vi.fn(),
  register: vi.fn(),
  destroy: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@volcengine/amk-editor', () => ({
  AmkEditor: class {
    constructor(options: unknown) {
      sdk.open(options);
    }
    whenReady = sdk.ready;
    fetchProjectMaterials = sdk.list;
    importMaterials = sdk.register;
    destroy = sdk.destroy;
  },
  createAmkDraftUploader: sdk.uploader,
}));
vi.mock('./connection', () => ({
  loadConnection: () => ({
    mediakitKey: 'fixture-a',
    storage: 'tos://fixture',
    accessKey: 'fixture',
    secretKey: 'fixture',
  }),
  connected: () => true,
  validStorage: () => true,
  saveConnection: async (value: unknown) => value,
}));
vi.mock('../project/project-backup', () => ({ readCardMedia: sdk.read }));

function pending<T>() {
  let finish!: (result: T) => void;
  const value = new Promise<T>(resolve => {
    finish = resolve;
  });
  return { value, finish: (result: T) => act(async () => finish(result)) };
}

const response = (id = 'created') => Response.json({ data: { project_id: id } });
const clip = () => new Blob(['test'], { type: 'video/mp4' });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', sdk.create);
  sdk.create.mockImplementation(async () => response());
  sdk.ready.mockResolvedValue(undefined);
  sdk.list.mockResolvedValue([]);
  sdk.read.mockResolvedValue(clip());
  sdk.uploader.mockImplementation(() => ({ upload: sdk.upload, destroy: sdk.release }));
  sdk.upload.mockResolvedValue({ url: 'tos://fixture/video' });
  sdk.register.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// As in Studio, closing the editor keeps the same workspace and its update function.
function studio(existing?: string, strict = false) {
  let current: ProjectState = {
    ...initialState(),
    title: 'Sample',
    cards: [{ id: 'one', kind: 'video', name: 'First', src: 'blob:first', x: 1, y: 1 }],
    sequence: [{ id: 'shot', cardId: 'one', duration: 3 }],
    ...(existing && { fineCut: { projectId: existing } }),
  };
  let publish!: (next: ProjectState) => void;
  const update = vi.fn<UpdateProject>(recipe => {
    current = produce(current, recipe);
    publish(current);
  });
  const toast = vi.fn();
  const close = vi.fn();
  function Workspace({ open }: { open: boolean }) {
    const [project, setProject] = useState(current);
    publish = setProject;
    return open ? (
      <FineCut project={project} update={update} toast={toast} onClose={close} />
    ) : null;
  }
  const page = render(<Workspace open />, { reactStrictMode: strict });
  return {
    update,
    toast,
    close,
    id: () => current.fineCut?.projectId,
    show: (open: boolean) => page.rerender(<Workspace open={open} />),
  };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('creates and binds just one editing project in StrictMode and imports once', async () => {
  const app = studio(undefined, true);
  expect(sdk.create).toHaveBeenCalledOnce();
  await waitFor(() => expect(app.toast).toHaveBeenCalledOnce(), { timeout: 10000 });
  expect(app.update).toHaveBeenCalledOnce();
  expect(app.update.mock.calls[0][1]).toBe(false);
  expect(app.id()).toBe('created');
  expect(sdk.open).toHaveBeenCalledOnce();
  expect(sdk.upload).toHaveBeenCalledOnce();
  expect(sdk.register).toHaveBeenCalledOnce();
});

it('opens the bound project and uses the latest clips after visiting settings', async () => {
  const app = studio();
  await waitFor(() => expect(app.toast).toHaveBeenCalledOnce(), { timeout: 10000 });
  click('连接设置');
  act(() =>
    app.update(draft => {
      draft.cards[0].name = 'Second';
      draft.cards[0].src = 'blob:second';
    }),
  );
  click('取消');
  await waitFor(() => expect(sdk.register).toHaveBeenCalledTimes(2));
  expect(sdk.create).toHaveBeenCalledOnce();
  expect(sdk.read.mock.calls[1][0].src).toBe('blob:second');
  expect(sdk.open.mock.calls[1][0].projectId).toBe('created');
  expect(sdk.destroy).toHaveBeenCalledOnce();
  sdk.open.mock.calls[0][0].header.onBack();
  expect(app.close).not.toHaveBeenCalled();
});

it('shares an outstanding creation across settings and closing then reopening the same workspace', async () => {
  const created = pending<Response>();
  sdk.create.mockReturnValue(created.value);
  const app = studio();
  click('连接设置');
  click('取消');
  app.show(false);
  app.show(true);
  expect(sdk.create).toHaveBeenCalledOnce();
  await created.finish(response());
  await waitFor(() => expect(sdk.open).toHaveBeenCalledOnce());
  expect(app.update).toHaveBeenCalledOnce();
  expect(app.id()).toBe('created');
});

it('retains a submitted creation after close without starting the editor or uploading', async () => {
  const created = pending<Response>();
  sdk.create.mockReturnValue(created.value);
  const app = studio();
  app.show(false);
  await created.finish(response());
  expect(app.id()).toBe('created');
  expect(sdk.open).not.toHaveBeenCalled();
  expect(sdk.upload).not.toHaveBeenCalled();
  app.show(true);
  await waitFor(() => expect(sdk.open).toHaveBeenCalledOnce());
  expect(sdk.create).toHaveBeenCalledOnce();
});

it.each(['old', 'new'])(
  'does not bind a project created for a superseded key when %s finishes first',
  async order => {
    const first = pending<Response>();
    const second = pending<Response>();
    sdk.create.mockReturnValueOnce(first.value).mockReturnValueOnce(second.value);
    const app = studio();
    click('连接设置');
    fireEvent.change(screen.getByLabelText('AI MediaKit API Key'), {
      target: { value: 'fixture-b' },
    });
    click('保存并打开精剪');
    await waitFor(() => expect(sdk.create).toHaveBeenCalledTimes(2));
    if (order === 'old') {
      await first.finish(response('old'));
      expect(app.id()).toBeUndefined();
      await second.finish(response('new'));
    } else {
      await second.finish(response('new'));
      await first.finish(response('old'));
    }
    await waitFor(() => expect(sdk.open).toHaveBeenCalledOnce());
    expect(app.id()).toBe('new');
    expect(app.update).toHaveBeenCalledOnce();
    expect(sdk.open.mock.calls[0][0].projectId).toBe('new');
    expect(sdk.open.mock.calls[0][0].getHeaders()['x-frameout-mediakit-key']).toBe('fixture-b');
  },
);

it('does not overwrite an editing project bound while creation was pending', async () => {
  const created = pending<Response>();
  sdk.create.mockReturnValue(created.value);
  const app = studio();
  act(() =>
    app.update(draft => {
      draft.fineCut = { projectId: 'already-bound' };
    }),
  );
  await created.finish(response());
  await waitFor(() => expect(sdk.open).toHaveBeenCalledOnce());
  expect(app.id()).toBe('already-bound');
  expect(sdk.open.mock.calls[0][0].projectId).toBe('already-bound');
});

it.each(['ready', 'list', 'read', 'upload', 'register'] as const)(
  'stops at %s on close, ignores late work and disposes each resource once',
  async stage => {
    const blocked = pending<unknown>();
    sdk[stage].mockReturnValue(blocked.value);
    const app = studio('saved');
    await waitFor(() => expect(sdk[stage]).toHaveBeenCalledOnce());
    app.show(false);
    expect(sdk.destroy).toHaveBeenCalledOnce();
    const releasedAtClose = sdk.release.mock.calls.length;
    const argument = sdk[stage].mock.calls[0][1];
    const abortedAtClose = stage === 'read' ? argument?.aborted : argument?.signal.aborted;
    await blocked.finish(stage === 'read' ? clip() : stage === 'upload' ? {} : []);
    if (stage === 'ready') expect(sdk.list).not.toHaveBeenCalled();
    if (stage === 'ready' || stage === 'list') expect(sdk.uploader).not.toHaveBeenCalled();
    if (stage === 'read') expect(sdk.upload).not.toHaveBeenCalled();
    if (stage !== 'register') expect(sdk.register).not.toHaveBeenCalled();
    expect(app.toast).not.toHaveBeenCalled();
    if (stage === 'read' || stage === 'upload' || stage === 'register')
      expect(abortedAtClose).toBe(true);
    if (stage === 'read' || stage === 'upload' || stage === 'register')
      expect(releasedAtClose).toBe(1);
    expect(sdk.release).toHaveBeenCalledTimes(sdk.uploader.mock.calls.length);
    expect(sdk.destroy).toHaveBeenCalledOnce();
    expect(sdk.create).not.toHaveBeenCalled();
  },
);

it('disposes a failed initialization once without closing an editor opened later', async () => {
  sdk.ready.mockRejectedValueOnce(new Error('Not ready'));
  const app = studio('saved');
  await screen.findByRole('alert');
  expect(sdk.destroy).toHaveBeenCalledOnce();
  expect(sdk.list).not.toHaveBeenCalled();
  click('连接设置');
  click('取消');
  await waitFor(() => expect(sdk.list).toHaveBeenCalledOnce());
  expect(sdk.destroy).toHaveBeenCalledOnce();
  sdk.open.mock.calls[0][0].header.onClose();
  expect(app.close).not.toHaveBeenCalled();
  app.show(false);
  expect(sdk.destroy).toHaveBeenCalledTimes(2);
});

it('bounds a stalled creation without automatically replaying a submitted request', async () => {
  const deadline = new AbortController();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  sdk.create.mockImplementationOnce(
    (_, options: RequestInit) =>
      new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(Error('timeout')));
      }),
  );
  const app = studio(undefined, true);
  expect(timer).toHaveBeenCalledOnce();
  expect(sdk.create.mock.calls[0][1].signal).toBe(deadline.signal);
  await act(async () => deadline.abort());
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(sdk.create).toHaveBeenCalledOnce();
  expect(app.update).not.toHaveBeenCalled();
  expect(sdk.open).not.toHaveBeenCalled();
});

it('does not share a creation between two workspaces with the same title and key', async () => {
  const first = pending<Response>();
  sdk.create.mockReturnValueOnce(first.value).mockResolvedValueOnce(response('second'));
  const one = studio();
  one.show(false);
  const two = studio();
  await waitFor(() => expect(two.id()).toBe('second'));
  await first.finish(response('first'));
  expect(one.id()).toBe('first');
  expect(two.id()).toBe('second');
  expect(sdk.create).toHaveBeenCalledTimes(2);
  expect(sdk.open).toHaveBeenCalledOnce();
  expect(sdk.open.mock.calls[0][0].projectId).toBe('second');
});

it('does not upload materials again when the editor reports the completed import', async () => {
  const app = studio();
  await waitFor(() => expect(app.toast).toHaveBeenCalledOnce());
  sdk.list.mockResolvedValue(sdk.register.mock.calls[0][0]);
  click('连接设置');
  click('取消');
  await waitFor(() => expect(sdk.list).toHaveBeenCalledTimes(2));
  expect(sdk.create).toHaveBeenCalledOnce();
  expect(sdk.read).toHaveBeenCalledOnce();
  expect(sdk.upload).toHaveBeenCalledOnce();
  expect(sdk.register).toHaveBeenCalledOnce();
  expect(sdk.release).toHaveBeenCalledOnce();
});
