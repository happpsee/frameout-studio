import { cleanup, render, screen } from '@testing-library/react';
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
  members: [],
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
