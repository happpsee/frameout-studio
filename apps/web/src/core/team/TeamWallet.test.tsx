import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { login, resetAccountForTests, setSource } from '../../shell/settings/account';
import { createProject, findProject } from '../project/projects';
import { useGeneration } from '../generation/useGeneration';
import { initialState, preferenceOnly } from '../project/project';
import { PaymentChoice, ProjectPayment } from './ProjectPayment';
import TeamWallet from './TeamWallet';

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const team = {
  id: 'team',
  name: '动画组',
  owner: true,
  canPublish: true,
  members: [{ userId: 2, email: 'user@x.co', owner: false, canPublish: true }],
  invites: [],
};
const statement = {
  balance_fen: 1250,
  members: [{ user_id: 2, email: 'user@x.co', spent_fen: 120, held_fen: 80, limit_fen: 350 }],
  projects: [
    {
      email: 'user@x.co',
      user_id: 2,
      project_id: 'film',
      project_title: '海',
      spent_fen: 120,
      held_fen: 80,
    },
  ],
  entries: [],
};

it('requires confirmation and uses integer fen for deposits and lifetime caps', async () => {
  const user = userEvent.setup();
  const requests = vi.fn(async (_path: string, _init: RequestInit) => Response.json(statement));
  vi.stubGlobal('fetch', requests);
  render(<TeamWallet team={team} />);
  expect(await screen.findByText('海')).toBeTruthy();
  await user.type(screen.getByLabelText('转入金额（元）'), '12.34');
  await user.click(screen.getByRole('button', { name: '从个人余额转入' }));
  expect(requests).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: '确认转入 ¥12.34' }));
  expect(JSON.parse(String(requests.mock.calls[1][1].body))).toMatchObject({ amount_fen: 1234 });
  await user.click(screen.getByRole('button', { name: '调整额度 user@x.co' }));
  const input = screen.getByLabelText('累计额度（元）');
  await user.clear(input);
  await user.type(input, '5.55');
  await user.click(screen.getByRole('button', { name: '保存' }));
  expect(requests.mock.calls[2][0]).toBe('/api/account/teams/team/wallet/members/2');
  expect(JSON.parse(String(requests.mock.calls[2][1].body))).toEqual({ limit_fen: 555 });
});

function delayedResponse() {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => {
    resolve = done;
  });
  return { pending, finish: (response: Response) => act(async () => resolve(response)) };
}

const failure = (message: string) => Response.json({ error: { message } }, { status: 503 });
const button = (name: string) => screen.getByRole('button', { name });

async function openWallet() {
  const user = userEvent.setup();
  const requests = vi.fn().mockResolvedValueOnce(Response.json(statement));
  vi.stubGlobal('fetch', requests);
  const view = render(<TeamWallet team={team} />);
  await screen.findByText('¥12.50');
  async function deposit() {
    await user.type(screen.getByLabelText('转入金额（元）'), '1');
    await user.click(button('从个人余额转入'));
    await user.click(button('确认转入 ¥1.00'));
  }
  return { user, requests, view, deposit };
}

it('keeps a confirmed transfer ahead of an older refresh and accepts a later manual refresh', async () => {
  const { user, requests, deposit } = await openWallet();
  const stale = delayedResponse();
  requests
    .mockReturnValueOnce(stale.pending)
    .mockResolvedValueOnce(Response.json({ ...statement, balance_fen: 1350 }))
    .mockResolvedValueOnce(Response.json({ ...statement, balance_fen: 1450 }));
  await user.click(button('刷新账单'));
  await deposit();
  await screen.findByText('¥13.50');
  await stale.finish(Response.json(statement));
  expect(screen.getByText('¥13.50')).toBeTruthy();
  await user.click(button('刷新账单'));
  expect(await screen.findByText('¥14.50')).toBeTruthy();
  expect(requests.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual([
    'GET',
    'GET',
    'POST',
    'GET',
  ]);
});

it('keeps the transfer error and reuses its request ID after a late read succeeds', async () => {
  const { user, requests, deposit } = await openWallet();
  const stale = delayedResponse();
  requests
    .mockReturnValueOnce(stale.pending)
    .mockResolvedValueOnce(failure('转入结果待核对'))
    .mockResolvedValueOnce(Response.json(statement))
    .mockResolvedValueOnce(Response.json({ ...statement, balance_fen: 1350 }));
  await user.click(button('刷新账单'));
  await deposit();
  await screen.findByRole('alert');
  await stale.finish(Response.json(statement));
  expect(screen.getByRole('alert').textContent).toBe('转入结果待核对');
  await user.click(button('刷新账单'));
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(button('确认转入 ¥1.00'));
  await screen.findByText('¥13.50');
  const transfers = requests.mock.calls.filter(([url]) => url.endsWith('/transfers'));
  expect(transfers).toHaveLength(2);
  expect(JSON.parse(transfers[0][1].body)).toMatchObject({
    amount_fen: 100,
    request_id: expect.any(String),
  });
  expect(transfers[1][1].body).toBe(transfers[0][1].body);
});

it('ignores a stale read error after saving a new cap', async () => {
  const { user, requests } = await openWallet();
  const stale = delayedResponse();
  requests.mockReturnValueOnce(stale.pending).mockResolvedValueOnce(
    Response.json({
      ...statement,
      members: [{ ...statement.members[0], limit_fen: 555 }],
    }),
  );
  await user.click(button('刷新账单'));
  await user.click(button('调整额度 user@x.co'));
  const input = screen.getByLabelText('累计额度（元）');
  await user.clear(input);
  await user.type(input, '5.55');
  await user.click(button('保存'));
  await stale.finish(failure('读取失败'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('调整额度 user@x.co').textContent).toContain('¥5.55');
});

it('does not start a competing read when team details change during a transfer', async () => {
  const { view, requests, deposit } = await openWallet();
  const transfer = delayedResponse();
  requests.mockReturnValueOnce(transfer.pending).mockResolvedValueOnce(Response.json(statement));
  await deposit();
  view.rerender(<TeamWallet team={{ ...team }} />);
  await transfer.finish(Response.json({ ...statement, balance_fen: 1350 }));
  expect(screen.getByText('¥13.50')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(2);
});

it('refreshes once after a transfer if a member left while the reply was pending', async () => {
  const { view, requests, deposit } = await openWallet();
  const transfer = delayedResponse();
  requests
    .mockReturnValueOnce(transfer.pending)
    .mockResolvedValueOnce(Response.json({ ...statement, balance_fen: 1350, members: [] }));
  await deposit();
  view.rerender(<TeamWallet team={{ ...team, members: [] }} />);
  view.rerender(<TeamWallet team={{ ...team, members: [] }} />);
  expect(requests).toHaveBeenCalledTimes(2);
  await transfer.finish(Response.json({ ...statement, balance_fen: 1350 }));
  expect(requests.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual([
    'GET',
    'POST',
    'GET',
  ]);
  expect(screen.getByText('¥13.50')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '调整额度 user@x.co' })).toBeNull();
});

it('rechecks the roster after a cap change even if a new member replaced one with the same count', async () => {
  const { user, view, requests } = await openWallet();
  const saving = delayedResponse();
  const person = { ...team.members[0], userId: 3, email: 'new@x.co' };
  requests.mockReturnValueOnce(saving.pending).mockResolvedValueOnce(
    Response.json({
      ...statement,
      members: [{ ...statement.members[0], user_id: person.userId, email: person.email }],
    }),
  );
  await user.click(button('调整额度 user@x.co'));
  await user.click(button('保存'));
  view.rerender(<TeamWallet team={{ ...team, members: [person] }} />);
  expect(requests).toHaveBeenCalledTimes(2);
  await saving.finish(Response.json(statement));
  expect(requests.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual([
    'GET',
    'PATCH',
    'GET',
  ]);
  expect(button('调整额度 new@x.co')).toBeTruthy();
});

it('preserves an uncertain transfer and its request ID until the owner checks the ledger', async () => {
  const { user, view, requests, deposit } = await openWallet();
  const transfer = delayedResponse();
  requests
    .mockReturnValueOnce(transfer.pending)
    .mockResolvedValueOnce(Response.json({ ...statement, members: [] }))
    .mockResolvedValueOnce(Response.json({ ...statement, members: [], balance_fen: 1350 }));
  await deposit();
  view.rerender(<TeamWallet team={{ ...team, members: [] }} />);
  await transfer.finish(failure('转入结果待核对'));
  await act(async () => view.rerender(<TeamWallet team={{ ...team, members: [] }} />));
  expect(requests).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert').textContent).toBe('转入结果待核对');
  await user.click(button('刷新账单'));
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(button('确认转入 ¥1.00'));
  expect(requests.mock.calls[3][1].body).toBe(requests.mock.calls[1][1].body);
  expect(await screen.findByText('¥13.50')).toBeTruthy();
});

it('asks for a ledger check if a transfer reply cannot be read', async () => {
  const { requests, deposit } = await openWallet();
  requests.mockResolvedValueOnce(new Response('{'));
  await deposit();
  expect(screen.getByRole('alert').textContent).toContain('核对流水');
  expect(button('确认转入 ¥1.00')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(2);
});

it('remembers the payer per project, keeps it out of saved model preferences, and sends it at generation', async () => {
  const user = userEvent.setup();
  const calls = vi.fn(async (path: string, _init: RequestInit) =>
    path.endsWith('/login')
      ? Response.json({ token: 'test', account: { id: 2, email: 'user@x.co', balance_fen: 1200 } })
      : Response.json({ error: { code: 'TEAM_LIMIT', message: '额度不足' } }, { status: 402 }),
  );
  vi.stubGlobal('fetch', calls);
  await login('user@x.co', 'password', false);
  setSource('image', 'account');
  const project = createProject('第一集', undefined, team);
  const other = createProject('第二集', undefined, team);
  function Generate() {
    const { generate, config } = useGeneration({
      getProject: initialState,
      update: vi.fn(),
      toast: vi.fn(),
    });
    return (
      <button
        type="button"
        onClick={() => void generate(undefined, { prompt: '海', mode: 'image' })}
      >
        {config.teamBilling?.project_title ?? '个人'}
        {JSON.stringify(preferenceOnly(config)).includes('teamBilling') ? 'leak' : ''}
      </button>
    );
  }
  const view = render(
    <ProjectPayment projectId={project.id}>
      <PaymentChoice />
      <Generate />
    </ProjectPayment>,
  );
  await user.click(screen.getByRole('button', { name: '团队钱包 · 动画组' }));
  expect(findProject(project.id)?.teamWalletUser).toBe(2);
  expect(findProject(other.id)?.teamWalletUser).toBeUndefined();
  await user.click(screen.getByRole('button', { name: '第一集' }));
  const request = calls.mock.calls.find(([url]) => url === '/api/ai/team');
  expect(JSON.parse(String(request?.[1].body))).toMatchObject({
    account: true,
    teamBilling: { user_id: 2, team_id: 'team', project_id: project.id, project_title: '第一集' },
  });
  view.unmount();
  render(
    <ProjectPayment projectId={project.id}>
      <PaymentChoice />
      <Generate />
    </ProjectPayment>,
  );
  await user.click(screen.getByRole('button', { name: '个人余额' }));
  expect(findProject(project.id)?.teamWalletUser).toBeUndefined();
});
