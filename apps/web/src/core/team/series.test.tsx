import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { accountCall } from '../../shell/settings/account';
import TeamEpisodes from './TeamEpisodes';
import SeriesAccess, { changeGrant } from './SeriesAccess';
import TeamInbox, { type Notice, useInbox } from './TeamInbox';

vi.mock('../../shell/settings/account', async original => ({
  ...(await original<typeof import('../../shell/settings/account')>()),
  accountCall: vi.fn(),
}));
afterEach(cleanup);
const team = {
  id: 'alpha',
  name: '海岸',
  owner: true,
  canPublish: true,
  invites: [],
  members: [
    { userId: 1, email: 'owner@example.org', owner: true, canPublish: true },
    { userId: 2, email: 'artist@example.org', owner: false, canPublish: false },
  ],
};

it('grants viewing implicitly but keeps editing and delivering separate', () => {
  const edit = changeGrant([], 2, 'edit', true);
  expect(edit).toEqual([{ user_id: 2, edit: true, deliver: false }]);
  const both = changeGrant(edit, 2, 'deliver', true);
  expect(changeGrant(both, 2, 'edit', false)).toEqual([{ user_id: 2, edit: false, deliver: true }]);
  expect(changeGrant(both, 2, 'view', false)).toEqual([]);
});

it('sends no grant until the owner saves and includes the current revision', async () => {
  const series = { id: 's', title: '海岸', revision: 3, edit: true, deliver: true, grants: [] };
  const updated = vi.fn();
  vi.mocked(accountCall).mockResolvedValueOnce([{ ...series, revision: 4 }]);
  render(<SeriesAccess team={team} series={[series]} onChange={updated} />);
  fireEvent.click(screen.getByLabelText('artist@example.org 能交付'));
  expect((screen.getByLabelText('artist@example.org 能看') as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText('artist@example.org 能改') as HTMLInputElement).checked).toBe(
    false,
  );
  expect(accountCall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保存权限' }));
  await waitFor(() => expect(updated).toHaveBeenCalled());
  const [path, init] = vi.mocked(accountCall).mock.calls[0];
  expect(path).toBe('/teams/alpha/series/s');
  expect(init?.method).toBe('PATCH');
  expect(JSON.parse(String(init?.body))).toEqual({
    title: '海岸',
    revision: 3,
    grants: [{ user_id: 2, edit: false, deliver: true }],
  });
});

it('marks the chosen notice and opens the exact shot with its version and time', async () => {
  const item: Notice = {
    id: 8,
    kind: 'mention',
    actor: 1,
    label: '第一集',
    episode_id: 'e',
    number: 3,
    version: 2,
    at_ms: 1250,
    seen: false,
    created_at: '2026-12-20T10:00:00Z',
  };
  const open = vi.fn();
  vi.mocked(accountCall)
    .mockResolvedValueOnce({ items: [item], unread: 1 })
    .mockResolvedValueOnce({ items: [{ ...item, seen: true }], unread: 0 });
  function Harness() {
    return <TeamInbox team={team} inbox={useInbox(team.id)} open={open} />;
  }
  render(<Harness />);
  fireEvent.click(await screen.findByRole('button', { name: '查看镜头' }));
  expect(open).toHaveBeenCalledWith(item);
  expect(accountCall).toHaveBeenLastCalledWith('/teams/alpha/notices/8', {
    method: 'PATCH',
    body: '{}',
  });
  expect(await screen.findByText('0 条未读')).toBeTruthy();
});

it('does not substitute another episode when access to a notice target ends', async () => {
  const item: Notice = {
    id: 1,
    kind: 'mention',
    actor: 1,
    label: '旧分集',
    episode_id: 'revoked',
    number: 1,
    version: 1,
    at_ms: 0,
    seen: false,
    created_at: '2026-12-20T10:00:00Z',
  };
  vi.mocked(accountCall).mockResolvedValueOnce([{ id: 'other', title: '其他分集' }]);
  render(<TeamEpisodes team={team} target={item} series={[]} />);
  expect((await screen.findByRole('alert')).textContent).toContain('无权查看');
  expect(accountCall).toHaveBeenCalledTimes(1);
});
