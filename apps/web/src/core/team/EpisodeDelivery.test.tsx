import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountCall, login, resetAccountForTests } from '../../shell/settings/account';
import type { Card } from '../../types';
import EpisodeDelivery from './EpisodeDelivery';
import { privateFile, privateVideos, type Run, type Slot } from './episodes';

vi.mock('../../shell/settings/account', async original => ({
  ...(await original<typeof import('../../shell/settings/account')>()),
  accountCall: vi.fn(),
}));
vi.mock('../project/projects', () => ({
  listProjects: () => [{ id: 'project', title: '本地项目' }],
}));
vi.mock('./episodes', async original => ({
  ...(await original<typeof import('./episodes')>()),
  privateFile: vi.fn(),
  privateVideos: vi.fn(),
}));

const path = '/teams/shore/episodes/tide';
const policyPath = '/teams/shore/delivery-policy';
const slot: Slot = {
  number: 3,
  revision: 5,
  assignee_id: 2,
  status: 'redo',
  takes: [{ id: 'old', version: 1, duration_ms: 5000, author_id: 2, notes: [] }],
};
const policy = { enabled: true, max_bytes: 1024 * 1024, max_duration_ms: 5000 };
const card: Card = { id: 'video', name: '素材', kind: 'video', x: 1, y: 2, src: '' };
const run: Run = request =>
  request.then(
    () => true,
    () => false,
  );
const call = vi.mocked(accountCall);
const uploads = () => call.mock.calls.filter(([, init]) => init?.method === 'POST');
const button = () => screen.getByRole('button', { name: '交付镜头 3 给团队' }) as HTMLButtonElement;
const reject = (status: number, code?: string) =>
  Object.assign(new Error('failed'), { status, code });
const file = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: 'video/mp4' });
const show = () => render(<EpisodeDelivery path={path} shot={slot} run={run} />);

function pending() {
  let resolve!: (data: unknown) => void;
  let fail!: (error: Error) => void;
  const request = new Promise<unknown>((yes, no) => {
    resolve = yes;
    fail = no;
  });
  return { request, resolve, fail };
}

function metadata(player: HTMLVideoElement, seconds: number) {
  Object.defineProperty(player, 'duration', { value: seconds, configurable: true });
  Object.defineProperty(player, 'videoWidth', { value: 640, configurable: true });
  Object.defineProperty(player, 'videoHeight', { value: 360, configurable: true });
  fireEvent.loadedMetadata(player);
}

async function pick(seconds = 5) {
  fireEvent.change(screen.getByLabelText('我的项目'), { target: { value: 'project' } });
  await screen.findByRole('option', { name: '1 · 素材' });
  fireEvent.change(screen.getByLabelText('交付视频'), { target: { value: card.id } });
  await waitFor(() => expect(document.querySelector('video')).toBeTruthy());
  const player = document.querySelector('video')!;
  metadata(player, seconds);
  return player;
}

beforeEach(() => {
  call.mockReset();
  vi.mocked(privateVideos).mockResolvedValue([card, { ...card, id: 'next', name: '下一条' }]);
  vi.mocked(privateFile).mockResolvedValue(file(policy.max_bytes));
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:preview';
      static revokeObjectURL = vi.fn();
    },
  );
});

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('waits for policy and metadata, then sends the exact boundary only on an explicit click', async () => {
  const limits = pending();
  const write = pending();
  call.mockReturnValueOnce(limits.request).mockReturnValueOnce(write.request);
  show();
  await pick();
  expect(call).toHaveBeenCalledWith(policyPath);
  expect(button().disabled).toBe(true);
  await act(async () => limits.resolve(policy));
  expect(screen.getByText(/上限.*1 MiB.*5 秒/)).toBeTruthy();
  expect(screen.getByText(/当前视频.*1 MiB.*5 秒/)).toBeTruthy();
  expect(uploads()).toHaveLength(0);
  fireEvent.click(button());
  fireEvent.click(button());
  expect(uploads()).toHaveLength(1);
  const [route, init] = uploads()[0];
  expect(route).toBe(path + '/deliver');
  expect((init?.body as FormData).get('duration_ms')).toBe('5000');
  await act(async () => write.resolve({}));
});

it('blocks uploads while paused without affecting earlier takes', async () => {
  call.mockResolvedValue({ ...policy, enabled: false });
  show();
  await pick();
  expect(screen.getByText(/已暂停.*已交付/)).toBeTruthy();
  expect(button().disabled).toBe(true);
  expect(uploads()).toHaveLength(0);
  expect(slot.takes[0].id).toBe('old');
});

it('shows the selected size and duration, including a single byte or millisecond over the limit', async () => {
  call.mockResolvedValue(policy);
  vi.mocked(privateFile).mockResolvedValueOnce(file(policy.max_bytes + 1));
  show();
  await pick(5.001);
  expect(screen.getByText(/当前视频.*5\.001 秒/)).toBeTruthy();
  expect(screen.getByText(/超出大小上限 1 B/)).toBeTruthy();
  expect(screen.getByText(/超出时长上限 0\.001 秒/)).toBeTruthy();
  expect(button().disabled).toBe(true);
  expect(uploads()).toHaveLength(0);
});

it.each([0, NaN, Infinity, -1])('rejects invalid metadata duration %s', async seconds => {
  call.mockResolvedValue(policy);
  show();
  await pick(seconds);
  expect(screen.getByRole('alert').textContent).toContain('无法读取视频');
  expect(button().disabled).toBe(true);
});

it('invalidates previously loaded metadata on a playback error and resets it when switching clips', async () => {
  call.mockResolvedValue(policy);
  show();
  const player = await pick(2);
  expect(button().disabled).toBe(false);
  fireEvent.error(player);
  expect(button().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('交付视频'), { target: { value: 'next' } });
  await waitFor(() => expect(document.querySelector('video')).toBeTruthy());
  metadata(player, 1);
  expect(button().disabled).toBe(true);
  metadata(document.querySelector('video')!, 4);
  expect(button().disabled).toBe(false);
  expect(uploads()).toHaveLength(0);
});

it('uses legacy limits only for an uncoded 404', async () => {
  call.mockRejectedValueOnce(reject(404));
  show();
  await pick(900);
  expect(screen.getByText(/上限.*100 MiB.*900 秒/)).toBeTruthy();
  expect(button().disabled).toBe(false);
  expect(uploads()).toHaveLength(0);
});

it.each([reject(404, 'NO_TEAM'), reject(404, 'NOT_FOUND'), reject(503), new Error('offline')])(
  'fails closed on %s and retries only the read',
  async error => {
    call.mockRejectedValueOnce(error).mockResolvedValueOnce(policy);
    show();
    await pick();
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(uploads()).toHaveLength(0);
  },
);

it.each([
  null,
  { ...policy, enabled: 'true' },
  { ...policy, max_bytes: 0 },
  { ...policy, max_duration_ms: 900001 },
  { ...policy, max_bytes: 100 * 1024 * 1024 + 1 },
])('does not deliver against malformed policy %j', async value => {
  call.mockResolvedValue(value);
  show();
  await pick();
  expect(button().disabled).toBe(true);
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  expect(uploads()).toHaveLength(0);
});

it.each([
  [403, 'DELIVERY_DISABLED', { ...policy, enabled: false }],
  [413, 'CLIP_SIZE', { ...policy, max_bytes: 1024 }],
  [422, 'CLIP_DURATION', { ...policy, max_duration_ms: 2000 }],
] as const)(
  'reloads limits after %s %s, preserving the clip without resubmitting',
  async (status, code, changed) => {
    call
      .mockResolvedValueOnce(policy)
      .mockRejectedValueOnce(reject(status, code))
      .mockResolvedValueOnce(changed)
      .mockResolvedValueOnce(policy);
    show();
    const player = await pick();
    fireEvent.click(button());
    await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
    expect(call).toHaveBeenLastCalledWith(policyPath);
    expect(button().disabled).toBe(true);
    expect(document.querySelector('video')).toBe(player);
    fireEvent.click(screen.getByRole('button', { name: '刷新限制' }));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(uploads()).toHaveLength(1);
  },
);

it('allows a manual retry after an unrelated upload failure', async () => {
  call.mockResolvedValueOnce(policy).mockRejectedValueOnce(reject(503)).mockResolvedValueOnce({});
  show();
  await pick();
  fireEvent.click(button());
  await waitFor(() => expect(button().disabled).toBe(false));
  expect(call).toHaveBeenCalledTimes(2);
  fireEvent.click(button());
  await waitFor(() => expect(uploads()).toHaveLength(2));
});

it('ignores the old team response when the episode changes', async () => {
  const stale = pending();
  call.mockReturnValueOnce(stale.request).mockResolvedValueOnce({ ...policy, enabled: false });
  const view = show();
  view.rerender(<EpisodeDelivery path="/teams/other/episodes/tide" shot={slot} run={run} />);
  await screen.findByText(/已暂停.*已交付/);
  await act(async () => stale.resolve(policy));
  expect(call).toHaveBeenLastCalledWith('/teams/other/delivery-policy');
  expect(screen.getByText(/已暂停.*已交付/)).toBeTruthy();
});

it('never follows up a late upload failure using another account', async () => {
  const old = pending();
  call.mockResolvedValueOnce(policy).mockReturnValueOnce(old.request);
  show();
  await pick();
  fireEvent.click(button());
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        token: 'new-session',
        account: { email: 'member@example.test', balance_fen: 0 },
      }),
    ),
  );
  await act(() => login('member@example.test', 'testing', false));
  await act(async () => old.fail(reject(403, 'DELIVERY_DISABLED')));
  expect(call).toHaveBeenCalledTimes(2);
  expect(document.querySelector('video')).toBeNull();
});
