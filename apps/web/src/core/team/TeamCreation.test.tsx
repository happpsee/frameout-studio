import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import { login, resetAccountForTests } from '../../shell/settings/account';
import { loadTeams } from './teams';
import TeamsPage from './TeamsPage';

const owner = { id: 'first', name: '海岸组', role: 'owner', can_publish: true };
const made = { ...owner, id: 'made' };
const detail = (team: typeof owner) => Response.json({ ...team, members: [], invites: [] });
const name = () => screen.getByLabelText('新团队的名字') as HTMLInputElement;
const type = (value: string) => fireEvent.change(name(), { target: { value } });
const button = () => screen.getByRole('button', { name: '新建团队' }) as HTMLButtonElement;
const submit = () => fireEvent.submit(name().form!);
const signIn = (user: string) => login(user + '@example.test', 'test-only', false);

async function setup(creation: () => Response | Promise<Response>) {
  const writes: { name: string; request_id: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/login')) {
      const { email } = JSON.parse(String(init.body));
      return Response.json({ token: 'fixture-' + email, account: { email, balance_fen: 10 } });
    }
    if (url.endsWith('/teams')) {
      if (init.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return creation();
      }
      return Response.json({ teams: writes.length ? [owner, made] : [] });
    }
    if (url.endsWith('/notices')) return Response.json({ items: [], unread: 0 });
    if (url.endsWith('/wallet'))
      return Response.json({ balance_fen: 0, entries: [], projects: [], members: [] });
    return detail(url.endsWith('/made') ? made : owner);
  });
  await signIn('one');
  await loadTeams();
  render(<TeamsPage />);
  type(owner.name);
  return writes;
}

afterEach(() => {
  cleanup();
  setLocale('zh-CN');
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('sends a single request while pending and preserves the next draft', async () => {
  let finish!: (reply: Response) => void;
  const pending = new Promise<Response>(resolve => (finish = resolve));
  const writes = await setup(() => pending);
  submit();
  submit();
  expect(writes).toHaveLength(1);
  expect(button().disabled).toBe(true);
  type('晨光组');
  await act(async () => finish(detail(made)));
  expect(name().value).toBe('晨光组');
  expect(button().disabled).toBe(false);
  expect(screen.getAllByRole('button', { name: /海岸组/ })[1].getAttribute('aria-pressed')).toBe(
    'true',
  );
});

it('retries an unconfirmed creation only on explicit submit and permits a new same-name team after success', async () => {
  const writes = await setup(
    vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockImplementation(() => detail(made)),
  );
  submit();
  expect((await screen.findByRole('alert')).textContent).toContain('核对');
  expect(writes).toHaveLength(1);
  expect(writes[0].request_id).toMatch(/^[a-f0-9]{32}$/);
  type(' 海岸组 ');
  submit();
  await waitFor(() => expect(name().value).toBe(''));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(writes[1]).toEqual(writes[0]);
  type(owner.name);
  submit();
  await waitFor(() => expect(name().value).toBe(''));
  expect(writes[2].request_id).not.toBe(writes[0].request_id);
});

it('isolates changed names and new sessions from a previous unconfirmed request', async () => {
  const writes = await setup(() => Response.json({}, { status: 503 }));
  submit();
  await screen.findByRole('alert');
  type('晨光组');
  submit();
  await waitFor(() => expect(button().disabled).toBe(false));
  await act(async () => void (await signIn('two')));
  expect(name().value).toBe('');
  expect(screen.queryByRole('alert')).toBeNull();
  type('晨光组');
  submit();
  await screen.findByRole('alert');
  expect(new Set(writes.map(write => write.request_id)).size).toBe(3);
});

it('explains a team creation limit in English and keeps the draft available', async () => {
  const writes = await setup(() =>
    Response.json(
      { error: { code: 'TEAM_CREATION_LIMIT', message: '已达团队创建上限' } },
      { status: 409 },
    ),
  );
  const field = name();
  act(() => setLocale('en'));
  fireEvent.submit(field.form!);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/team creation limit/i);
  expect(alert.textContent).toContain('invitation');
  expect(field.value).toBe(owner.name);
  expect(writes).toHaveLength(1);
});
