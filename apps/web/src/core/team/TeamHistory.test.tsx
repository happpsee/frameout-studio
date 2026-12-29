import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorldAsset } from '../world/world-library';
import { keepAsOwn, switchTeamVersion } from './team-import';
import { assetVersions, teamAssets, type TeamVersion } from './team-library';
import TeamLibrary from './TeamLibrary';
import { TeamBadge } from './TeamVersionDialog';

vi.mock('./team-library', () => ({ assetVersions: vi.fn(), teamAssets: vi.fn() }));
vi.mock('./team-import', () => ({
  keepAsOwn: vi.fn(async () => {}),
  switchTeamVersion: vi.fn(async () => {}),
}));

const team = { id: 't1', name: '海岸', owner: false, canPublish: false };
const look = { id: 'look', name: '默认', description: '', images: [] };
function version(number: number, description: string, assetId = '白狐'): TeamVersion {
  return {
    number,
    assetId,
    content: {
      name: assetId,
      kind: 'character',
      aliases: [],
      world: '',
      description,
      looks: [look],
    },
    publishedBy: '小林',
    publishedAt: '2026-05-01T00:00:00Z',
  };
}
const repeated = [version(2, '戴帽子'), version(2, '穿雨衣')];
const first = version(1, '打着伞');
const third = version(3, '穿大衣');

function copy(number: number, before?: number, teamId = team.id): WorldAsset {
  return {
    id: 'local',
    worldId: 'world',
    name: '白狐',
    kind: 'character',
    aliases: [],
    description: '',
    looks: [look],
    createdAt: 1,
    fromTeam: { teamId, assetId: '白狐', version: number, before },
  };
}

function pending() {
  let resolve!: (versions: TeamVersion[]) => void;
  const promise = new Promise<TeamVersion[]>(done => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('selects records with the same number, author and time individually', async () => {
  vi.mocked(teamAssets).mockResolvedValueOnce([repeated[0]]);
  vi.mocked(assetVersions).mockResolvedValueOnce([...repeated, first]);
  render(<TeamLibrary team={team} />);
  const list = within(await screen.findByRole('list', { name: '版本' }));
  const one = await list.findByRole('button', { name: /第 2 版 · 同号记录 1\/2/ });
  const two = list.getByRole('button', { name: /第 2 版 · 同号记录 2\/2/ });
  expect(list.getAllByRole('button', { pressed: true })).toEqual([one]);
  expect(screen.getByText('戴帽子')).toBeTruthy();
  fireEvent.click(two);
  expect(list.getAllByRole('button', { pressed: true })).toEqual([two]);
  expect(screen.getByText('穿雨衣')).toBeTruthy();
  fireEvent.click(list.getByRole('button', { name: /第 1 版/ }));
  expect(screen.getByText('打着伞')).toBeTruthy();
});

it('ignores the old asset history after switching assets', async () => {
  const old = pending();
  const next = version(1, '在树上', '灰雀');
  vi.mocked(teamAssets).mockResolvedValueOnce([third, next]);
  vi.mocked(assetVersions).mockReturnValueOnce(old.promise).mockResolvedValueOnce([next]);
  render(<TeamLibrary team={team} />);
  fireEvent.click(await screen.findByRole('button', { name: /灰雀/ }));
  expect(screen.getByText('在树上')).toBeTruthy();
  await act(async () => old.resolve([third, first]));
  expect(screen.getByText('在树上')).toBeTruthy();
  expect(screen.queryByText('打着伞')).toBeNull();
});

it('ignores a late asset list from the previous team', async () => {
  const old = pending();
  vi.mocked(teamAssets).mockReturnValueOnce(old.promise).mockResolvedValueOnce([first]);
  vi.mocked(assetVersions).mockResolvedValueOnce([first]);
  const view = render(<TeamLibrary team={team} />);
  view.rerender(<TeamLibrary team={{ ...team, id: 'other', name: '山谷' }} />);
  expect(await screen.findByText('打着伞')).toBeTruthy();
  await act(async () => old.resolve([]));
  expect(screen.getByText('打着伞')).toBeTruthy();
});

function compare(asset: WorldAsset) {
  const view = render(<TeamBadge asset={asset} />);
  fireEvent.click(screen.getByTitle('看团队版本'));
  return view;
}

it('does not guess the current record and can switch to a unique version', async () => {
  vi.mocked(assetVersions).mockResolvedValueOnce([third, ...repeated, first]);
  compare(copy(2));
  expect(await screen.findByText(/项目只保存版号/)).toBeTruthy();
  expect(screen.getByText(/团队资产库逐条查看/)).toBeTruthy();
  expect(screen.getByText(/项目关联第 2 版/)).toBeTruthy();
  expect(screen.queryByText(/现在用的|戴帽子|穿雨衣/)).toBeNull();
  const duplicate = screen.getByRole('option', { name: /第 2 版/ });
  expect(duplicate.hasAttribute('disabled')).toBe(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '换成第 3 版' }));
  });
  expect(switchTeamVersion).toHaveBeenCalledWith('local', third);
});

it('does not offer a repeated version as a new version or a rollback', async () => {
  vi.mocked(assetVersions).mockResolvedValueOnce([...repeated, first]);
  compare(copy(1, 2));
  expect(await screen.findByText('现在用的：第 1 版')).toBeTruthy();
  expect(screen.queryByText(/之前用的|戴帽子|穿雨衣/)).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } });
  expect(screen.queryByRole('button', { name: /换成|退回/ })).toBeNull();
  expect(switchTeamVersion).not.toHaveBeenCalled();
});

it('keeps the local copy available even if every version has the same number', async () => {
  vi.mocked(assetVersions).mockResolvedValueOnce(repeated);
  compare(copy(2));
  expect(await screen.findByText(/项目只保存版号/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /换成|退回/ })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '复制一份，自己改' }));
  });
  expect(keepAsOwn).toHaveBeenCalledWith('local');
});

it('keeps the existing rollback for unambiguous history', async () => {
  vi.mocked(assetVersions).mockResolvedValueOnce([third, first]);
  compare(copy(3, 1));
  expect(await screen.findByText('现在用的：第 3 版')).toBeTruthy();
  expect(screen.queryByText(/同号/)).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '退回第 1 版' }));
  });
  expect(switchTeamVersion).toHaveBeenCalledWith('local', first);
});

it('isolates late comparisons across teams with the same asset number', async () => {
  const old = pending();
  vi.mocked(assetVersions).mockReturnValueOnce(old.promise).mockResolvedValueOnce([first]);
  const view = compare(copy(1));
  view.rerender(<TeamBadge asset={copy(1, undefined, 't2')} />);
  expect(await screen.findByText('打着伞')).toBeTruthy();
  await act(async () => old.resolve([third, version(1, '旧团队')]));
  expect(screen.queryByText('旧团队')).toBeNull();
  expect(screen.queryByRole('button', { name: /换成/ })).toBeNull();
});
