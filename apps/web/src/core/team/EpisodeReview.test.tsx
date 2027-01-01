import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountBytes, accountCall } from '../../shell/settings/account';
import type { Notice } from './TeamInbox';
import type { Cut } from './episodes';
import TeamEpisodes from './TeamEpisodes';
import TeamWorkspace from './TeamWorkspace';

vi.mock('../../shell/settings/account', async original => ({
  ...(await original<typeof import('../../shell/settings/account')>()),
  accountCall: vi.fn(),
  accountBytes: vi.fn(),
}));

const team = {
  id: 'crew',
  name: 'Film',
  owner: true,
  canPublish: true,
  invites: [],
  members: [
    { userId: 1, email: 'owner@example.test', owner: true, canPublish: true },
    { userId: 2, email: 'artist@example.test', owner: false, canPublish: false },
  ],
};
const take = { id: 'current', version: 2, author_id: 2, duration_ms: 5200, notes: [] };
const shot = {
  number: 4,
  revision: 3,
  assignee_id: 2,
  status: 'submitted' as const,
  takes: [take, { ...take, id: 'old', version: 1 }],
};
const cut: Cut = {
  id: 'ep',
  title: '出发',
  editor_id: null,
  series_id: null,
  me: 1,
  can_direct: true,
  can_comment: true,
  viewers: [1, 2],
  deliverers: [2],
  shots: [shot, { ...shot, number: 7, takes: [{ ...take, id: 'other' }] }],
};
const notice: Notice = {
  id: 10,
  kind: 'mention',
  actor: 2,
  label: cut.title,
  episode_id: 'ep',
  number: 4,
  version: 2,
  at_ms: 1245,
  seen: false,
  created_at: '',
};
const route = '/teams/crew/episodes';
const api = vi.mocked(accountCall);
const clip = vi.mocked(accountBytes);
const revoke = vi.fn();
const media = () => new Blob(['film'], { type: 'video/mp4' });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const player = () => document.querySelector('video')!;
const review = () => screen.getByLabelText('审片意见') as HTMLTextAreaElement;
const start = (target?: Notice) => render(<TeamEpisodes team={team} target={target} series={[]} />);
const loaded = async () => {
  await waitFor(() => expect(player()).toBeTruthy());
  fireEvent.loadedMetadata(player());
  fireEvent.loadedData(player());
};
function noWrite() {
  expect(api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
}

beforeEach(() => {
  let sequence = 0;
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:film-' + ++sequence;
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  api.mockReset().mockImplementation(async path => (path === route ? [cut] : cut));
  clip.mockReset().mockImplementation(async () => media());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('does not substitute the first shot for a missing notification target, even on refresh', async () => {
  start({ ...notice, number: 90 });
  await screen.findByText(/镜头 90.*不存在/);
  expect(clip).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('交付版本')).toBeNull();
  fireEvent.click(button('刷新'));
  await screen.findByText(/镜头 90.*不存在/);
  expect(clip).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /07.*artist/ }));
  await loaded();
  expect(clip).toHaveBeenCalledWith('/teams/crew/clips/other/video');
  noWrite();
});

it.each([{ takes: [] }, { takes: shot.takes }])(
  'requires an explicit choice when the requested version is unavailable (%#)',
  async ({ takes }) => {
    api.mockResolvedValueOnce([cut]).mockResolvedValueOnce({ ...cut, shots: [{ ...shot, takes }] });
    start({ ...notice, version: 8 });
    await screen.findByText(/第 8 版.*不存在/);
    expect(clip).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('审片意见')).toBeNull();
    if (takes.length) {
      fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '2' } });
      await loaded();
      expect(clip).toHaveBeenCalledWith('/teams/crew/clips/current/video');
    }
    noWrite();
  },
);

it('retries the original episode after the list or detail failed, without falling back', async () => {
  api
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([{ ...cut, id: 'first' }, cut])
    .mockRejectedValueOnce(new Error('offline'));
  start(notice);
  await screen.findByRole('alert');
  fireEvent.click(button('重试'));
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await loaded();
  expect(api.mock.calls.map(([url]) => url)).toEqual([
    route,
    route,
    route + '/ep',
    route,
    route + '/ep',
  ]);
  expect(player().currentTime).toBe(1.245);
  noWrite();
});

it('opens the exact read-only take and seeks to the millisecond of the notice', async () => {
  start({ ...notice, version: 1 });
  await loaded();
  expect(player().currentTime).toBe(1.245);
  expect(clip).toHaveBeenCalledWith('/teams/crew/clips/old/video');
  expect(screen.queryByLabelText('审片意见')).toBeNull();
  expect(screen.getByText(/历史版本/)).toBeTruthy();
  noWrite();
});

it('gates submit on decoded data and seek completion, including after a playback fault', async () => {
  start(notice);
  await screen.findByLabelText('审片意见');
  await waitFor(() => expect(player()).toBeTruthy());
  fireEvent.loadedMetadata(player());
  fireEvent.change(review(), { target: { value: '保留意见' } });
  fireEvent.change(screen.getByLabelText('提及成员'), { target: { value: '2' } });
  expect(button('通过').disabled).toBe(true);
  fireEvent.loadedData(player());
  expect(button('通过').disabled).toBe(true);
  fireEvent.seeked(player());
  expect(button('通过').disabled).toBe(false);
  fireEvent.seeking(player());
  expect(button('通过').disabled).toBe(true);
  fireEvent.seeked(player());
  fireEvent.error(player());
  for (const label of ['留言', '通过', '重做']) {
    expect(button(label).disabled).toBe(true);
    fireEvent.click(button(label));
  }
  noWrite();
  fireEvent.click(button('重试加载视频'));
  await loaded();
  expect(revoke).toHaveBeenCalledWith('blob:film-1');
  expect(clip).toHaveBeenCalledTimes(2);
  expect(review().value).toBe('保留意见');
  expect((screen.getByLabelText('提及成员') as HTMLSelectElement).value).toBe('2');
  fireEvent.seeked(player());
  fireEvent.click(button('留言'));
  await waitFor(() => expect(review().value).toBe(''));
  const [path, init] = api.mock.calls.at(-1)!;
  expect(path).toBe(route + '/ep/review');
  expect(JSON.parse(String(init?.body))).toMatchObject({
    take_id: 'current',
    revision: 3,
    at_ms: 1245,
    message: '保留意见',
    mention_id: 2,
  });
});

it('recovers from a failed fetch without retrying any write, and revokes URLs on switch', async () => {
  clip.mockRejectedValueOnce(new Error('connection reset'));
  const { unmount } = start();
  await screen.findByRole('alert');
  expect(button('重做').disabled).toBe(true);
  fireEvent.change(review(), { target: { value: '未发送' } });
  fireEvent.click(button('重试加载视频'));
  await loaded();
  expect(review().value).toBe('未发送');
  fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '1' } });
  await loaded();
  expect(screen.queryByLabelText('审片意见')).toBeNull();
  fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '2' } });
  await loaded();
  expect(review().value).toBe('未发送');
  fireEvent.click(screen.getByRole('button', { name: /07.*artist/ }));
  await loaded();
  expect(review().value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: /04.*artist/ }));
  await loaded();
  expect(review().value).toBe('未发送');
  unmount();
  expect(revoke).toHaveBeenCalledTimes(5);
  noWrite();
});

it('drops an old response after switching versions and keeps a successful review separate', async () => {
  let finish!: (data: Blob) => void;
  clip.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  start();
  await screen.findByLabelText('交付版本');
  fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '1' } });
  await loaded();
  await act(async () => finish(media()));
  expect(player().src).toBe('blob:film-1');
  expect(screen.queryByLabelText('审片意见')).toBeNull();
  noWrite();
});

it('keeps a chosen version and note separate when a newer delivery arrives on refresh', async () => {
  start();
  await loaded();
  fireEvent.change(review(), { target: { value: '第二版意见' } });
  const next = { ...take, id: 'new', version: 3 };
  api
    .mockResolvedValueOnce([cut])
    .mockResolvedValueOnce({ ...cut, shots: [{ ...shot, takes: [next, ...shot.takes] }] });
  fireEvent.click(button('刷新'));
  await screen.findByText(/历史版本/);
  expect(screen.queryByLabelText('审片意见')).toBeNull();
  expect(screen.getByText(/第二版意见/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '3' } });
  await loaded();
  expect(review().value).toBe('');
  noWrite();
});

it('does not allow approval when the notification time falls outside the clip', async () => {
  start({ ...notice, at_ms: 64000 });
  await waitFor(() => expect(player()).toBeTruthy());
  fireEvent.loadedMetadata(player());
  expect((await screen.findByRole('alert')).textContent).toMatch(/时间点/);
  expect(button('通过').disabled).toBe(true);
  noWrite();
});

it('keeps failed opinions and does not replay a write on refresh', async () => {
  start();
  await loaded();
  fireEvent.change(review(), { target: { value: '保留意见' } });
  api.mockRejectedValueOnce(new Error('请刷新'));
  fireEvent.click(button('留言'));
  await screen.findByRole('alert');
  fireEvent.click(button('刷新'));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(review().value).toBe('保留意见');
  expect(api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('disables actions if autoplay rejects a non-recoverable playback error', async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
    new DOMException('bad decoder', 'NotSupportedError'),
  );
  start();
  await loaded();
  fireEvent.click(button('连播成片'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/无法播放/);
  expect(button('通过').disabled).toBe(true);
  noWrite();
});

it('opens the shot after explicitly leaving a missing notification version', async () => {
  start({ ...notice, version: 21 });
  await screen.findByText(/第 21 版.*不存在/);
  expect(clip).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /04.*artist/ }));
  await loaded();
  expect(clip).toHaveBeenCalledWith('/teams/crew/clips/current/video');
  noWrite();
});

function workspace() {
  api.mockImplementation(async path => {
    if (path.endsWith('/notices')) return { items: [{ ...notice, seen: true }], unread: 0 };
    if (path.endsWith('/series')) return [];
    return path === route ? [cut] : cut;
  });
  return render(
    <TeamWorkspace team={team} onReopenMembers={vi.fn()}>
      成员
    </TeamWorkspace>,
  );
}

async function openCuts() {
  fireEvent.click(button('分集成片'));
  await loaded();
}

it('releases the video but restores the unsent note, timestamp and mention after a tab visit', async () => {
  const visit = workspace();
  await openCuts();
  player().currentTime = 2.415;
  fireEvent.change(review(), { target: { value: '检查这里的剪辑' } });
  fireEvent.change(screen.getByLabelText('提及成员'), { target: { value: '2' } });
  fireEvent.click(button('通知中心'));
  expect(player()).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:film-1');
  await openCuts();
  expect(review().value).toBe('检查这里的剪辑');
  expect((screen.getByLabelText('提及成员') as HTMLSelectElement).value).toBe('2');
  expect(player().currentTime).toBe(2.415);
  visit.unmount();
  workspace();
  await openCuts();
  expect(review().value).toBe('');
  expect(player().currentTime).toBe(0);
  noWrite();
});

it('keeps the workspace on a pending review and never restores a submitted note', async () => {
  workspace();
  await openCuts();
  fireEvent.change(review(), { target: { value: '已完成' } });
  let finish!: (updated: Cut) => void;
  api.mockImplementationOnce(() => new Promise<Cut>(resolve => (finish = resolve)));
  fireEvent.click(button('留言'));
  expect(button('成员管理').disabled).toBe(true);
  await act(async () => finish(cut));
  expect(button('成员管理').disabled).toBe(false);
  fireEvent.click(button('成员管理'));
  await openCuts();
  expect(review().value).toBe('');
  expect(api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('honors an explicit notification seek without moving the saved draft timestamp', async () => {
  workspace();
  await openCuts();
  player().currentTime = 2.415;
  fireEvent.change(review(), { target: { value: '私有草稿' } });
  fireEvent.click(button('通知中心'));
  fireEvent.click(await screen.findByRole('button', { name: '查看镜头' }));
  await loaded();
  expect(player().currentTime).toBe(1.245);
  fireEvent.click(button('成员管理'));
  await openCuts();
  expect(player().currentTime).toBe(2.415);
  expect(review().value).toBe('私有草稿');
  noWrite();
});

it('keeps the text but does not mention a member who has since rejoined', async () => {
  const panel = (membershipId: string) => (
    <TeamWorkspace
      team={{ ...team, members: [team.members[0], { ...team.members[1], membershipId }] }}
      onReopenMembers={vi.fn()}
    >
      成员
    </TeamWorkspace>
  );
  const visit = workspace();
  visit.rerender(panel('a'.repeat(32)));
  await openCuts();
  fireEvent.change(review(), { target: { value: '查看剪辑' } });
  fireEvent.change(screen.getByLabelText('提及成员'), { target: { value: '2' } });
  fireEvent.click(button('成员管理'));
  visit.rerender(panel('b'.repeat(32)));
  await openCuts();
  expect(review().value).toBe('查看剪辑');
  expect((screen.getByLabelText('提及成员') as HTMLSelectElement).value).toBe('');
  noWrite();
});
