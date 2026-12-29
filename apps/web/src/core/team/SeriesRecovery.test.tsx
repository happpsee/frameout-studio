import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { login, resetAccountForTests } from '../../shell/settings/account';
import TeamWorkspace from './TeamWorkspace';

const team = {
  id: 'shore',
  name: '潮汐',
  owner: true,
  canPublish: true,
  invites: [],
  members: [
    { userId: 1, email: 'owner@example.test', owner: true, canPublish: true },
    { userId: 2, email: 'editor@example.test', owner: false, canPublish: false },
    { userId: 3, email: 'sound@example.test', owner: false, canPublish: false },
  ],
};
const show = { id: 'a', title: '春日', revision: 1, edit: true, deliver: true, grants: [] };
const other = { ...show, id: 'b', title: '夏日' };
const grant = { user_id: 2, edit: false, deliver: true };
const latest = { ...show, title: '春日·新版', revision: 2, grants: [grant] };
const base = '/api/account/teams/shore';
const fail = (code: string, status = 409) =>
  Response.json({ error: { code, message: code } }, { status });
const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const title = () => screen.getByLabelText('剧名') as HTMLInputElement;
const selector = () => screen.getByLabelText('选择剧集') as HTMLSelectElement;
const select = (value: string) => fireEvent.change(selector(), { target: { value } });
const rename = (value: string) => fireEvent.change(title(), { target: { value } });
const save = () => fireEvent.click(btn('保存权限'));
const open = () => fireEvent.click(btn('剧集权限'));
const edit = () => screen.getByLabelText('editor@example.test 能改') as HTMLInputElement;
const signIn = () => login('new@example.test', 'testing', false);

async function setup(
  list: () => Response | Promise<Response>,
  write = vi.fn(),
  members = () => team.members,
) {
  const requests = vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith('/login'))
      return Response.json({
        token: 'mock',
        account: { email: 'new@example.test', balance_fen: 0 },
      });
    if (path.endsWith('/notices')) return Response.json({ items: [], unread: 0 });
    if (path === base)
      return Response.json({
        ...team,
        role: 'owner',
        members: members().map(m => ({
          user_id: m.userId,
          email: m.email,
          role: m.owner ? 'owner' : 'member',
        })),
      });
    if (path === base + '/series' && !init.method) return list();
    if (path.includes('/series')) return write(path, init);
    throw Error('Unexpected request');
  });
  vi.stubGlobal('fetch', requests);
  render(
    <TeamWorkspace team={team} onReopenMembers={vi.fn()}>
      <span>Members</span>
    </TeamWorkspace>,
  );
  open();
  return requests;
}
afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('selects exactly the created series even when a different new one has the same title', async () => {
  const mine = { ...show, id: 'mine' };
  const write = vi.fn(() =>
    Response.json({ created_id: mine.id, series: [show, mine] }, { status: 201 }),
  );
  await setup(() => Response.json([]), write);
  await screen.findByLabelText('剧名');
  rename(show.title);
  save();
  await waitFor(() => expect(selector().value).toBe(mine.id));
  expect(write).toHaveBeenCalledWith(
    base + '/series',
    expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"include_created":true'),
    }),
  );
  expect(selector().options[1].text).not.toBe(selector().options[2].text);
});

it('never guesses a legacy creation result or leaves the submitted form ready for a second POST', async () => {
  const write = vi.fn(() => Response.json([show, { ...show, id: 'second' }], { status: 201 }));
  await setup(() => Response.json([]), write);
  await screen.findByLabelText('剧名');
  rename(show.title);
  save();
  expect(await screen.findByText(/已新建.*手动选择/)).toBeTruthy();
  expect(selector().value).toBe('');
  expect(title().value).toBe('');
  expect(btn('保存权限').disabled).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});

it('preserves the draft across tab and series changes, compares a conflict and only writes on explicit save', async () => {
  const write = vi
    .fn()
    .mockImplementationOnce(() => fail('SERIES_CHANGED'))
    .mockImplementationOnce(() => Response.json([{ ...show, title: '本地', revision: 3 }, other]));
  await setup(() => Response.json([write.mock.calls.length ? latest : show, other]), write);
  await screen.findByLabelText('剧名');
  rename('本地');
  fireEvent.click(edit());
  select('b');
  rename('另一份草稿');
  select('a');
  expect(title().value).toBe('本地');
  save();
  expect(await screen.findByRole('alert')).toBeTruthy();
  await screen.findByRole('button', { name: '保留草稿继续编辑' });
  expect(btn('保存权限').disabled).toBe(true);
  expect(title().value).toBe('本地');
  expect(edit().checked).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('春日·新版');
  expect(screen.getByRole('alert').textContent).toContain('能交付');
  expect(write).toHaveBeenCalledTimes(1);
  fireEvent.click(btn('成员管理'));
  open();
  await screen.findByRole('button', { name: '保留草稿继续编辑' });
  fireEvent.click(btn('保留草稿继续编辑'));
  expect(write).toHaveBeenCalledTimes(1);
  expect(title().value).toBe('本地');
  save();
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  const [path, request] = write.mock.calls[1];
  expect(path).toBe(base + '/series/a');
  expect(JSON.parse(request.body)).toEqual({
    title: '本地',
    revision: 2,
    grants: [{ user_id: 2, edit: true, deliver: false }],
  });
  await screen.findByText(/已保存/);
  select('b');
  expect(title().value).toBe('另一份草稿');
});

it('lets the owner discard a conflicted draft and use server permissions without PATCHing', async () => {
  const write = vi.fn(() => fail('SERIES_CHANGED'));
  await setup(() => Response.json([write.mock.calls.length ? latest : show]), write);
  await screen.findByLabelText('剧名');
  rename('本地');
  save();
  fireEvent.click(await screen.findByRole('button', { name: '使用服务器版本' }));
  expect(title().value).toBe(latest.title);
  expect((screen.getByLabelText('editor@example.test 能交付') as HTMLInputElement).checked).toBe(
    true,
  );
  expect(write).toHaveBeenCalledTimes(1);
});

it('retries failed initial reads and conflict reads without losing the draft or repeating writes', async () => {
  const list = vi
    .fn()
    .mockImplementationOnce(() => fail('OFFLINE', 503))
    .mockImplementationOnce(() => Response.json([show]))
    .mockImplementationOnce(() => fail('OFFLINE', 503))
    .mockImplementationOnce(() => Response.json([latest]));
  const write = vi.fn(() => fail('SERIES_CHANGED'));
  await setup(list, write);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await screen.findByLabelText('剧名');
  rename('保留草稿');
  save();
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '使用服务器版本' });
  expect(title().value).toBe('保留草稿');
  expect(write).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(4);
});

it('requires confirmation to remove a former member after a rejected grant', async () => {
  const write = vi.fn(() => fail('INVALID_GRANT', 422));
  await setup(
    () => Response.json([show]),
    write,
    () => (write.mock.calls.length ? team.members.filter(m => m.userId !== 2) : team.members),
  );
  await screen.findByLabelText('剧名');
  fireEvent.click(edit());
  save();
  const remove = await screen.findByRole('button', { name: '移除失效授权' });
  expect(btn('保存权限').disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('editor@example.test');
  fireEvent.click(remove);
  expect(screen.queryByLabelText('editor@example.test 能改')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
});

it('does not load the old team after a conflict arrives on a later login', async () => {
  let resolve!: (result: Response) => void;
  const write = vi.fn(() => new Promise<Response>(done => (resolve = done)));
  const calls = await setup(() => Response.json([show]), write);
  await screen.findByLabelText('剧名');
  rename('旧账号');
  save();
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await act(signIn);
  const count = calls.mock.calls.length;
  await act(async () => resolve(fail('SERIES_CHANGED')));
  expect(calls).toHaveBeenCalledTimes(count);
});

it('blocks a duplicate POST after a lost reply until the owner has checked the refreshed list', async () => {
  const write = vi.fn(() => fail('OFFLINE', 502));
  await setup(() => Response.json(write.mock.calls.length ? [show] : []), write);
  await screen.findByLabelText('剧名');
  rename(show.title);
  save();
  await screen.findByRole('button', { name: '清空新建草稿' });
  expect(btn('保存权限').disabled).toBe(true);
  select(show.id);
  select('');
  expect(title().value).toBe(show.title);
  expect(btn('保存权限').disabled).toBe(true);
  fireEvent.click(btn('清空新建草稿'));
  expect(title().value).toBe('');
  expect(write).toHaveBeenCalledTimes(1);
});

it('treats malformed permissions as a read error and retries without writing an empty list', async () => {
  const write = vi.fn();
  const list = vi
    .fn()
    .mockImplementationOnce(() => Response.json([{ ...show, grants: null }]))
    .mockImplementationOnce(() => Response.json([latest]));
  await setup(list, write);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  await screen.findByLabelText('剧名');
  expect(title().value).toBe(latest.title);
  expect(write).not.toHaveBeenCalled();
});
