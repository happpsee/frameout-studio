import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import NewProjectDialog from '../../shell/lobby/NewProjectDialog';
import { login, logout, refreshAccount, resetAccountForTests } from '../../shell/settings/account';
import { loadTeams, subscribeTeams, teamsSnapshot } from './teams';
import TeamsPage from './TeamsPage';

const first = { id: 'first', name: '海岸组', role: 'owner', can_publish: true };
const next = { ...first, id: 'second', name: '山谷组' };
const list = (...teams: (typeof first)[]) => Response.json({ teams });
const detail = (team: typeof first, email = team.id + '@example.test') =>
  Response.json({
    ...team,
    members: [{ user_id: 8, email, role: 'member', can_publish: false }],
    invites: [],
  });
const unavailable = () => Response.json({ error: { message: 'offline' } }, { status: 503 });
const signIn = (name: string) => login(name + '@example.test', 'test-only', false);
function pending() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => (resolve = done));
  return { promise, resolve };
}

function fixture(teams: (path: string, method: string) => Response | Promise<Response>) {
  const requests = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice('/api/account'.length);
    if (path === '/login') {
      const { email } = JSON.parse(String(init.body));
      return Response.json({ token: 'fixture-' + email, account: { email, balance_fen: 10 } });
    }
    if (path === '/logout') return new Response(null, { status: 204 });
    if (path === '/me') return Response.json({ email: 'one@example.test', balance_fen: 20 });
    if (path.endsWith('/notices')) return Response.json({ items: [], unread: 0 });
    if (path.endsWith('/wallet'))
      return Response.json({ balance_fen: 0, entries: [], projects: [], members: [] });
    return teams(path, init.method ?? 'GET');
  });
  vi.stubGlobal('fetch', requests);
  return requests;
}

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('ignores a late team list after sign-out and does not refetch on balance updates', async () => {
  const old = pending();
  const requests = fixture(() => old.promise);
  await signIn('one');
  const load = loadTeams();
  const stop = subscribeTeams(() => {});
  try {
    await refreshAccount();
    expect(requests.mock.calls.filter(([url]) => url.endsWith('/teams'))).toHaveLength(1);
    await logout();
    old.resolve(list(first));
    await load;
    expect(teamsSnapshot()).toEqual([]);
  } finally {
    stop();
  }
});

it('does not expose a previous login while no component was subscribed', async () => {
  const requests = vi.fn().mockResolvedValueOnce(list(first)).mockResolvedValueOnce(list(next));
  fixture(requests);
  await signIn('one');
  await loadTeams();
  await signIn('two');
  expect.soft(teamsSnapshot()).toEqual([]);
  const stop = subscribeTeams(() => {});
  try {
    await waitFor(() => expect(teamsSnapshot().map(team => team.id)).toEqual(['second']));
  } finally {
    stop();
  }
});

it('keeps the latest list when earlier requests return or fail later', async () => {
  const old = pending();
  const requests = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(list(next));
  fixture(requests);
  await signIn('one');
  const slow = loadTeams();
  await loadTeams();
  old.resolve(unavailable());
  await slow;
  expect(teamsSnapshot().map(team => team.id)).toEqual(['second']);
});

it('distinguishes failed list and detail reads from an empty team and retries only the read', async () => {
  const requests = vi
    .fn()
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(list(first))
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(detail(first));
  fixture(requests);
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  expect(screen.queryByText(/建一个团队/)).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('团队列表');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect((await screen.findByRole('alert')).textContent).toContain('团队详情');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('first@example.test')).toBeTruthy();
  expect(requests.mock.calls).toEqual([
    ['/teams', 'GET'],
    ['/teams', 'GET'],
    ['/teams/first', 'GET'],
    ['/teams/first', 'GET'],
  ]);
});

it('hides old account details immediately even if both people belong to the same team', async () => {
  const second = pending();
  let reads = 0;
  fixture(path => {
    if (path === '/teams') return list(first);
    return ++reads === 1 ? detail(first) : second.promise;
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  expect(await screen.findByText('first@example.test')).toBeTruthy();
  await act(() => signIn('two'));
  expect(screen.queryByText('first@example.test')).toBeNull();
  second.resolve(detail(first, 'current@example.test'));
  expect(await screen.findByText('current@example.test')).toBeTruthy();
});

it('keeps the newer team visible when a membership change completes for the previous team', async () => {
  const change = pending();
  fixture((path, method) => {
    if (method === 'PATCH') return change.promise;
    if (path === '/teams') return list(first, next);
    return detail(path.endsWith('first') ? first : next);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /山谷组/ }));
  expect(await screen.findByText('second@example.test')).toBeTruthy();
  await act(async () => change.resolve(detail(first, 'old@example.test')));
  expect(screen.queryByText('old@example.test')).toBeNull();
  expect(screen.getByText('second@example.test')).toBeTruthy();
});

it('does not show a previously opened team after a quick return and a failed reload', async () => {
  const slow = pending();
  let opened = false;
  fixture(path => {
    if (path === '/teams') return list(first, next);
    if (path.endsWith('second')) return slow.promise;
    if (opened) return unavailable();
    opened = true;
    return detail(first);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  expect(await screen.findByText('first@example.test')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /山谷组/ }));
  fireEvent.click(screen.getByRole('button', { name: /海岸组/ }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  await act(async () => slow.resolve(detail(next)));
  expect(screen.queryByText('first@example.test')).toBeNull();
  expect(screen.queryByText('second@example.test')).toBeNull();
});

it('never follows up an old member removal using the next login', async () => {
  const removal = pending();
  const requests = fixture((path, method) => {
    if (method === 'DELETE') return removal.promise;
    if (path === '/teams') return list(first);
    return detail(first);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  fireEvent.click(await screen.findByRole('button', { name: /移除/ }));
  await act(() => signIn('two'));
  await screen.findByText('first@example.test');
  const before = requests.mock.calls.length;
  await act(async () => removal.resolve(new Response(null, { status: 204 })));
  expect(requests.mock.calls.length).toBe(before);
});

it('retries a malformed response in New project and keeps the personal option available', async () => {
  const retry = pending();
  fixture(vi.fn().mockResolvedValueOnce(Response.json({})).mockReturnValueOnce(retry.promise));
  await signIn('one');
  await loadTeams();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  const onCreate = vi.fn();
  render(<NewProjectDialog initial="all" onCreate={onCreate} onClose={() => {}} />);
  expect(screen.queryByText(/你还没有加入团队/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(screen.getByRole('status').textContent).toContain('正在加载团队列表');
  expect(screen.queryByText(/你还没有加入团队/)).toBeNull();
  retry.resolve(list());
  expect(await screen.findByText(/你还没有加入团队/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '创建' }));
  expect(onCreate).toHaveBeenCalledWith(undefined);
});

it('requires a matching team ID and member data before showing a workspace', async () => {
  const requests = vi
    .fn()
    .mockResolvedValueOnce(list(first))
    .mockResolvedValueOnce(detail(next))
    .mockResolvedValueOnce(Response.json({ ...first, members: [] }))
    .mockResolvedValueOnce(detail(first));
  fixture(requests);
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  for (let retry = 0; retry < 2; retry++) {
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    expect(screen.queryByText('second@example.test')).toBeNull();
  }
  expect(await screen.findByText('first@example.test')).toBeTruthy();
});

it('does not switch back after a late team creation finishes for a previous selection', async () => {
  const creation = pending();
  const made = { ...first, id: 'created', name: '林间组' };
  let created = false;
  fixture((path, method) => {
    if (method === 'POST') return creation.promise;
    if (path === '/teams') return created ? list(first, next, made) : list(first, next);
    return detail(path.endsWith('first') ? first : next);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  fireEvent.change(screen.getByLabelText('新团队的名字'), { target: { value: made.name } });
  fireEvent.click(screen.getByRole('button', { name: '新建团队' }));
  fireEvent.click(screen.getByRole('button', { name: /山谷组/ }));
  expect(await screen.findByText('second@example.test')).toBeTruthy();
  created = true;
  await act(async () => creation.resolve(detail(made)));
  expect(await screen.findByRole('button', { name: /林间组/ })).toBeTruthy();
  expect(screen.getByRole('heading', { name: next.name })).toBeTruthy();
});

it('leaves a different selected team alone when the previous team is left', async () => {
  const leave = pending();
  const third = { ...first, id: 'third', name: '晨光组' };
  const member = { ...first, role: 'member' };
  let left = false;
  fixture((path, method) => {
    if (method === 'DELETE') return leave.promise;
    if (path === '/teams') return left ? list(next, third) : list(member, next, third);
    if (path.endsWith('first')) return detail(member, 'one@example.test');
    return detail(path.endsWith('third') ? third : next);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  fireEvent.click(await screen.findByRole('button', { name: '退出团队' }));
  fireEvent.click(screen.getByRole('button', { name: '确定退出' }));
  fireEvent.click(screen.getByRole('button', { name: /晨光组/ }));
  expect(await screen.findByText('third@example.test')).toBeTruthy();
  left = true;
  await act(async () => leave.resolve(new Response(null, { status: 204 })));
  expect(screen.queryByRole('button', { name: /海岸组/ })).toBeNull();
  expect(screen.getByRole('heading', { name: third.name })).toBeTruthy();
});

it('serializes membership changes so each reply reflects all earlier writes to this team', async () => {
  const slow = pending();
  const updated = (count: number) =>
    Response.json({
      ...first,
      invites: [],
      members: [1, 2].map(id => ({
        user_id: id,
        email: id + '@example.test',
        role: 'member',
        can_publish: id <= count,
      })),
    });
  const patches: string[] = [];
  fixture((path, method) => {
    if (method === 'PATCH') {
      patches.push(path);
      return patches.length === 1 ? slow.promise : updated(2);
    }
    return path === '/teams' ? list(first) : updated(0);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  const boxes = await screen.findAllByRole('checkbox');
  await act(async () => {
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
  });
  expect.soft(patches).toEqual(['/teams/first/members/1']);
  await act(async () => slow.resolve(updated(1)));
  expect(patches).toEqual(['/teams/first/members/1', '/teams/first/members/2']);
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2);
});

it('does not carry the selected project owner to another login in the same team', async () => {
  fixture(() => list(first));
  await signIn('one');
  await loadTeams();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  const onCreate = vi.fn();
  render(<NewProjectDialog initial={first.id} onCreate={onCreate} onClose={() => {}} />);
  const checked = () =>
    (document.querySelector('input[name="owner"]:checked') as HTMLInputElement).value;
  expect(checked()).toBe(first.id);
  await act(() => signIn('two'));
  await screen.findByText(/海岸组/);
  expect(checked()).not.toBe(first.id);
  fireEvent.click(screen.getByRole('button', { name: '创建' }));
  expect(onCreate).toHaveBeenCalledWith(undefined);
});

it('keeps an unfinished episode when the active cuts tab is clicked again', async () => {
  const requests = fixture(path => {
    if (path === '/teams') return list(first);
    if (path.endsWith('/series') || path.endsWith('/episodes')) return Response.json([]);
    return detail(first);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  const cuts = await screen.findByRole('button', { name: '分集成片' });
  fireEvent.click(cuts);
  await screen.findByText(/团队创建者新建分集后/);
  fireEvent.click(screen.getByRole('button', { name: '新建分集' }));
  const title = screen.getByLabelText('分集名称') as HTMLInputElement;
  fireEvent.change(title, { target: { value: '第一集·草稿' } });
  const count = requests.mock.calls.length;
  fireEvent.click(cuts);
  expect(screen.getByLabelText('分集名称')).toBe(title);
  expect(title.value).toBe('第一集·草稿');
  expect(requests).toHaveBeenCalledTimes(count);
});

it.each([false, true])(
  'retains series drafts when a member refresh fails (already back in series: %s)',
  async switchBack => {
    const slow = pending();
    let reads = 0;
    const requests = fixture(path => {
      if (path === '/teams') return list(first);
      if (path.endsWith('/series')) return Response.json([]);
      return ++reads === 3 ? slow.promise : detail(first);
    });
    await signIn('one');
    await loadTeams();
    render(<TeamsPage />);
    const access = await screen.findByRole('button', { name: '剧集权限' });
    fireEvent.click(access);
    const title = () => screen.findByRole('textbox', { name: '剧名' });
    fireEvent.change(await title(), { target: { value: '未提交的新剧' } });
    fireEvent.click(screen.getByRole('button', { name: '成员管理' }));
    await waitFor(() => expect(reads).toBe(3));
    if (switchBack) fireEvent.click(access);
    await act(async () => slow.resolve(unavailable()));
    if (!switchBack) {
      expect((await screen.findByRole('alert')).textContent).toContain('团队详情');
      expect(screen.queryByRole('list', { name: '成员' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      await screen.findByRole('list', { name: '成员' });
      fireEvent.click(screen.getByRole('button', { name: '剧集权限' }));
    }
    expect(((await title()) as HTMLInputElement).value).toBe('未提交的新剧');
    const writes = requests.mock.calls.filter(
      ([url, init]) => url.includes('/teams/') && (init.method ?? 'GET') !== 'GET',
    );
    expect(writes).toHaveLength(0);
  },
);
