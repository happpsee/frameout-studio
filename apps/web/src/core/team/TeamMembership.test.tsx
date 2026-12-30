import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { login, resetAccountForTests } from '../../shell/settings/account';
import TeamsPage from './TeamsPage';

const first = 'a'.repeat(32);
const second = 'b'.repeat(32);
const team = { id: 'crew', name: '动画组', role: 'owner', can_publish: true };
const artist = 'artist@example.test';
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const title = { id: 'series', revision: 1, title: '晨光', grants: [], edit: true, deliver: true };

async function setup(owner = true) {
  let version = first;
  const writes: { path: string; body?: unknown }[] = [];
  const handler = async (url: string, init: RequestInit) => {
    const path = url.slice('/api/account'.length);
    const user = {
      user_id: 8,
      email: artist,
      role: 'member',
      can_publish: false,
      membership_id: version,
    };
    const mine = { ...team, role: owner ? 'owner' : 'member' };
    if (path === '/login')
      return Response.json({
        token: 'test',
        account: {
          id: owner ? 1 : 8,
          email: owner ? 'owner@example.test' : artist,
          balance_fen: 0,
        },
      });
    if (path === '/teams') return Response.json({ teams: [mine] });
    if (path === '/teams/crew') return Response.json({ ...mine, members: [user], invites: [] });
    if (path.endsWith('/notices')) return Response.json({ items: [], unread: 0 });
    if (path.endsWith('/wallet'))
      return Response.json({
        balance_fen: 0,
        projects: [],
        entries: [],
        members: [{ ...user, spent_fen: 0, held_fen: 0, limit_fen: 0 }],
      });
    if (path.endsWith('/series') && !init.method) return Response.json([title]);
    if (init.method) {
      writes.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      version = second;
      return Response.json(
        { error: { code: 'MEMBERSHIP_CHANGED', message: 'Server fallback' } },
        { status: 409 },
      );
    }
    throw Error('unexpected path ' + path);
  };
  vi.stubGlobal('fetch', handler);
  await login(owner ? 'owner@example.test' : artist, 'test-only', false);
  render(<TeamsPage />);
  await screen.findByText('团队钱包');
  return {
    writes,
    rejoin: () => {
      version = second;
    },
  };
}
afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it.each(['publish', 'remove', 'leave'])(
  'sends the membership displayed before a stale %s action',
  async action => {
    const { writes } = await setup(action !== 'leave');
    if (action === 'publish') fireEvent.click(screen.getByRole('checkbox', { name: '能发布' }));
    else if (action === 'leave') {
      click('退出团队');
      click('确定退出');
    } else click('移除 ' + artist);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual(
      action === 'publish'
        ? { path: '/teams/crew/members/8', body: { can_publish: true, membership_id: first } }
        : { path: '/teams/crew/members/8/' + first, body: undefined },
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/成员.*变更/);
  },
);

it('submits the membership on the original wallet row and clears the old draft on refresh', async () => {
  const { writes } = await setup();
  fireEvent.click(await screen.findByRole('button', { name: '调整额度 ' + artist }));
  const input = screen.getByLabelText('累计额度（元）');
  fireEvent.change(input, { target: { value: '50' } });
  click('保存');
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ membership_id: first, limit_fen: 5000 });
  expect((await screen.findByRole('alert')).textContent).toMatch(/成员.*变更/);
  click('刷新账单');
  await screen.findByRole('button', { name: '调整额度 ' + artist });
  expect(screen.queryByLabelText('累计额度（元）')).toBeNull();
  expect(writes).toHaveLength(1);
});

it('checks the grant against the member at editing time, even when the series revision did not change', async () => {
  const { writes } = await setup();
  click('剧集权限');
  const edit = await screen.findByLabelText(artist + ' 能改');
  fireEvent.click(edit);
  click('保存权限');
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({
    grants: [{ membership_id: first, user_id: 8, edit: true }],
  });
  await screen.findByRole('button', { name: '移除失效授权' });
  expect(button('保存权限').disabled).toBe(true);
  click('移除失效授权');
  fireEvent.click(screen.getByLabelText(artist + ' 能改'));
  click('保存权限');
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].body).toMatchObject({
    grants: [{ membership_id: second, user_id: 8, edit: true }],
  });
});

it('never silently retargets a new series draft to a rejoined member on refresh', async () => {
  const { writes, rejoin } = await setup();
  click('剧集权限');
  fireEvent.change(await screen.findByLabelText('选择剧集'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('剧名'), { target: { value: '新剧' } });
  fireEvent.click(screen.getByLabelText(artist + ' 能交付'));
  rejoin();
  click('刷新剧集');
  await screen.findByRole('button', { name: '移除失效授权' });
  expect(button('保存权限').disabled).toBe(true);
  expect(writes).toHaveLength(0);
});
