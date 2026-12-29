import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { accountBytes, accountCall } from '../../shell/settings/account';
import { deliver, time, type Slot } from './episodes';
import EpisodeReview from './EpisodeReview';

vi.mock('../../shell/settings/account', async original => ({
  ...(await original<typeof import('../../shell/settings/account')>()),
  accountCall: vi.fn(),
  accountBytes: vi.fn(async () => new Blob(['data'], { type: 'video/webm' })),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const shot: Slot = {
  number: 12,
  revision: 4,
  assignee_id: 2,
  status: 'submitted',
  takes: [
    { id: 'two', author_id: 2, version: 2, duration_ms: 5100, notes: [] },
    {
      id: 'one',
      author_id: 2,
      version: 1,
      duration_ms: 4500,
      notes: [{ author_id: 1, at_ms: 1800, message: '第一版', mention_id: 2, decision: 'redo' }],
    },
  ],
};
const team = {
  id: 'team',
  name: '作品',
  owner: true,
  canPublish: true,
  invites: [],
  members: [
    { userId: 1, email: 'owner@example.org', owner: true, canPublish: true },
    { userId: 2, email: 'artist@example.org', owner: false, canPublish: false },
  ],
};
const path = '/teams/team/episodes/a';

it('uploads just the chosen clip with a generic name and the assignment revision', async () => {
  await deliver(
    path,
    shot,
    new File(['frame'], 'private-title.webm', { type: 'video/webm' }),
    5100,
  );
  const [route, init] = vi.mocked(accountCall).mock.calls[0];
  expect(route).toBe(path + '/deliver');
  const form = init!.body as FormData;
  expect([...form.keys()]).toEqual(['number', 'revision', 'duration_ms', 'video']);
  expect(form.get('number')).toBe('12');
  expect(form.get('revision')).toBe('4');
  expect((form.get('video') as File).name).toBe('shot.webm');
  expect(time(59999)).toBe('01:00.00');
});

it('saves a frame-accurate review and keeps earlier versions read-only', async () => {
  const run = vi.fn(async () => true);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:clip';
      static revokeObjectURL = vi.fn();
    },
  );
  const { container } = render(
    <EpisodeReview
      team={team}
      shot={shot}
      canDirect
      path={path}
      run={run}
      next={vi.fn()}
      playing={false}
    />,
  );
  await waitFor(() => expect(container.querySelector('video')).toBeTruthy());
  const player = container.querySelector('video')!;
  fireEvent.loadedMetadata(player);
  fireEvent.loadedData(player);
  player.currentTime = 1.245;
  fireEvent.change(screen.getByLabelText('提及成员'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('审片意见'), { target: { value: '慢一点' } });
  fireEvent.click(screen.getByRole('button', { name: '重做' }));
  expect(accountCall).toHaveBeenCalledWith(path + '/review', {
    method: 'POST',
    body: expect.any(String),
  });
  expect(JSON.parse(String(vi.mocked(accountCall).mock.calls[0][1]!.body))).toEqual({
    take_id: 'two',
    revision: 4,
    at_ms: 1245,
    message: '慢一点',
    mention_id: 2,
    decision: 'redo',
  });
  fireEvent.change(screen.getByLabelText('交付版本'), { target: { value: '1' } });
  expect(accountBytes).toHaveBeenLastCalledWith('/teams/team/clips/one/video');
  expect(screen.queryByLabelText('审片意见')).toBeNull();
  expect(screen.getByText('第一版')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '通过' })).toBeNull();
});
