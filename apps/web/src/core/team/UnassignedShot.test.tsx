import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { accountCall } from '../../shell/settings/account';
import TeamEpisodes from './TeamEpisodes';

vi.mock('../../shell/settings/account', async original => ({
  ...(await original<typeof import('../../shell/settings/account')>()),
  accountCall: vi.fn(),
}));
afterEach(cleanup);

it('distinguishes an unassigned shot from a former member and offers no delivery', async () => {
  const team = {
    id: 'studio',
    name: '星海',
    owner: true,
    canPublish: true,
    members: [{ userId: 1, email: 'owner@example.test', owner: true, canPublish: true }],
    invites: [],
  };
  const episode = { id: 'ep', title: '片头', editor_id: null, series_id: null };
  vi.mocked(accountCall)
    .mockResolvedValueOnce([episode])
    .mockResolvedValueOnce({
      ...episode,
      me: 1,
      can_direct: true,
      can_comment: true,
      viewers: [1],
      deliverers: [1],
      shots: [{ number: 1, revision: 2, assignee_id: null, status: 'assigned', takes: [] }],
    });
  render(<TeamEpisodes team={team} series={[]} />);
  expect(await screen.findByRole('heading', { name: /镜头 1.*待分配/ })).toBeTruthy();
  expect(screen.queryByText('已离队')).toBeNull();
  expect(screen.queryByText(/等待负责人/)).toBeNull();
  expect(screen.getByText(/重新分配负责人/)).toBeTruthy();
  expect(screen.queryByLabelText('交付视频')).toBeNull();
  expect(screen.getByRole('button', { name: '分配镜头' })).toBeTruthy();
});
