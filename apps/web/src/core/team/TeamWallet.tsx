import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall, refreshAccount } from '../../shell/settings/account';
import { randomId } from '../project/random-id';
import type { TeamDetail } from './teams';
import './TeamWallet.css';

interface Spending {
  user_id: number;
  email: string;
  spent_fen: number;
  held_fen: number;
}
type Member = Spending & { limit_fen: number | null };
interface Statement {
  balance_fen: number;
  members: Member[];
  projects: (Spending & { project_id: string; project_title: string })[];
  entries: {
    id: number;
    email: string;
    project_title: string | null;
    amount_fen: number;
    status: 'transfer' | 'settled' | 'open' | 'void';
    detail: string;
    created_at: string;
  }[];
}
type Submit = (path: string, body: object, method?: 'PATCH' | 'POST') => Promise<boolean>;
const yuan = (value: number) => '¥' + (value / 100).toFixed(2);
function cents(value: string) {
  const [whole, decimal = ''] = value.split('.');
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) return null;
  const fen = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return fen <= 100_000_000 ? fen : null;
}

function Transfer({ submit }: { submit: Submit }) {
  const [amount, setAmount] = useState('');
  const [key, setKey] = useState('');
  const [confirm, setConfirm] = useState(false);
  const fen = cents(amount);
  async function pay() {
    if (!fen) return;
    if (await submit('/transfers', { amount_fen: fen, request_id: key })) {
      setAmount('');
      setConfirm(false);
      void refreshAccount();
    }
  }
  return (
    <div className="fo-wallet-row">
      {confirm && fen ? (
        <>
          <span>
            {msg(
              '从个人余额转入团队，转入后不可退回。',
              'Transfers from your personal balance are final.',
            )}
          </span>
          <button type="button" onClick={() => setConfirm(false)}>
            {msg('取消', 'Cancel')}
          </button>
          <button type="button" className="is-primary" onClick={() => void pay()}>
            {msg('确认转入', 'Confirm')} {yuan(fen)}
          </button>
        </>
      ) : (
        <>
          <input
            inputMode="decimal"
            aria-label={msg('转入金额（元）', 'Transfer (CNY)')}
            value={amount}
            placeholder={msg('金额（元）', 'CNY')}
            onChange={e => {
              setAmount(e.target.value);
              setKey(randomId());
            }}
          />
          <button
            type="button"
            className="is-primary"
            disabled={!fen}
            onClick={() => setConfirm(true)}
          >
            {msg('从个人余额转入', 'Transfer from personal balance')}
          </button>
        </>
      )}
    </div>
  );
}

function Limit({ person, submit }: { person: Member; submit: Submit }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (person.limit_fen === null) return <span>{msg('创建者', 'Owner')}</span>;
  const limit = person.limit_fen;
  const amount = cents(draft ?? '');
  if (draft === null)
    return (
      <button
        type="button"
        aria-label={msg('调整额度', 'Adjust limit') + ' ' + person.email}
        onClick={() => setDraft(String(limit / 100))}
      >
        {yuan(limit)} · {msg('调整', 'Edit')}
      </button>
    );
  const save = async () => {
    const ok = await submit('/members/' + person.user_id, { limit_fen: amount }, 'PATCH');
    if (ok) setDraft(null);
  };
  return (
    <div className="fo-wallet-row">
      <input
        aria-label={msg('累计额度（元）', 'Lifetime cap (CNY)')}
        inputMode="decimal"
        value={draft}
        onChange={e => setDraft(e.target.value)}
      />
      <button type="button" disabled={amount === null} onClick={() => void save()}>
        {msg('保存', 'Save')}
      </button>
      <button type="button" onClick={() => setDraft(null)}>
        {msg('取消', 'Cancel')}
      </button>
    </div>
  );
}

function Totals({ data, owner, submit }: { data: Statement; owner: boolean; submit: Submit }) {
  return (
    <>
      <p>
        {msg(
          '成员额度是累计上限，含预扣，默认 0 元。已提交的任务仍会结算。',
          'Member limits include pending charges and start at zero. Submitted tasks can still settle.',
        )}
      </p>
      <div className="fo-wallet-table">
        <table>
          <thead>
            <tr>
              <th>{msg('成员', 'Member')}</th>
              <th>{msg('已消费', 'Spent')}</th>
              <th>{msg('预扣中', 'Pending')}</th>
              <th>{msg('累计额度', 'Limit')}</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map(person => (
              <tr key={person.user_id}>
                <td>{person.email}</td>
                <td>{yuan(person.spent_fen)}</td>
                <td>{yuan(person.held_fen)}</td>
                <td>
                  {owner ? <Limit person={person} submit={submit} /> : yuan(person.limit_fen ?? 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!!data.projects.length && (
        <div className="fo-wallet-table">
          <table>
            <thead>
              <tr>
                <th>{msg('项目', 'Project')}</th>
                <th>{msg('成员', 'Member')}</th>
                <th>{msg('已消费', 'Spent')}</th>
                <th>{msg('预扣中', 'Pending')}</th>
              </tr>
            </thead>
            <tbody>
              {data.projects.map(project => (
                <tr key={project.user_id + ':' + project.project_id}>
                  <td title={project.project_id}>{project.project_title}</td>
                  <td>{project.email}</td>
                  <td>{yuan(project.spent_fen)}</td>
                  <td>{yuan(project.held_fen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Entries({ data }: { data: Statement }) {
  const statuses = {
    transfer: msg('转入', 'Deposit'),
    settled: msg('已结算', 'Settled'),
    open: msg('预扣中', 'Pending'),
    void: msg('已释放', 'Released'),
  };
  return (
    <details>
      <summary>{msg('最近 50 笔流水', 'Latest 50 entries')}</summary>
      <div className="fo-wallet-table">
        <table>
          <thead>
            <tr>
              <th>{msg('时间', 'Time')}</th>
              <th>{msg('成员', 'Member')}</th>
              <th>{msg('项目 / 用途', 'Project / Item')}</th>
              <th>{msg('金额', 'Amount')}</th>
            </tr>
          </thead>
          <tbody>
            {data.entries.map(item => (
              <tr key={item.id}>
                <td>{new Date(item.created_at).toLocaleString()}</td>
                <td>{item.email}</td>
                <td>
                  {item.project_title && (
                    <strong>
                      {item.project_title}
                      <br />
                    </strong>
                  )}
                  {item.detail}
                </td>
                <td>
                  {statuses[item.status]}{' '}
                  {item.status === 'void' ? <s>{yuan(-item.amount_fen)}</s> : yuan(item.amount_fen)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export default function TeamWallet({ team }: { team: TeamDetail }) {
  const [data, setData] = useState<Statement>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const path = '/teams/' + team.id + '/wallet';
  useEffect(() => {
    let live = true;
    void accountCall<Statement>(path).then(
      result => {
        if (live) {
          setData(result);
          setError('');
        }
      },
      (reason: Error) => {
        if (live) setError(reason.message);
      },
    );
    return () => {
      live = false;
    };
  }, [path, team, version]);
  const submit: Submit = async (endpoint, body, method = 'POST') => {
    setBusy(true);
    setError('');
    try {
      setData(
        await accountCall<Statement>(path + endpoint, { method, body: JSON.stringify(body) }),
      );
      return true;
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : msg('请刷新后核对流水', 'Refresh to verify the ledger.'),
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="fo-wallet" disabled={busy}>
      <div className="fo-wallet-row">
        <h2>{msg('团队钱包', 'Team wallet')}</h2>
        <button type="button" onClick={() => setVersion(v => v + 1)}>
          {msg('刷新账单', 'Refresh')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {data && (
        <>
          <div className="fo-wallet-row">
            <div className="fo-wallet-balance">
              <span>{msg('团队可用余额', 'Available balance')}</span>
              <strong>{yuan(data.balance_fen)}</strong>
            </div>
            {team.owner && <Transfer submit={submit} />}
          </div>
          <p>
            {msg(
              '在团队项目的 API 设置中选择「团队钱包」。只支付通过帧外账号发起的调用。',
              'Choose Team wallet in a team project’s API settings. Only FRAMEOUT account calls use the wallet.',
            )}
          </p>
          <Totals data={data} owner={team.owner} submit={submit} />
          {!!data.entries.length && <Entries data={data} />}
        </>
      )}
    </fieldset>
  );
}
