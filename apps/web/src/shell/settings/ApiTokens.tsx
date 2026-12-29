// Personal API tokens on a self-hosted server: let other programs (scripts, the agent plugin)
// generate, render and edit this person's projects through the engine API, without a page open.
import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from './account';

type Token = {
  id: number;
  name: string;
  created_at: string;
  used_at: string | null;
  expires_at?: string | null;
};
type TokenList = { tokens: Token[]; max_days?: number | null; can_create?: boolean };
const day = (iso: string) => new Date(iso).toLocaleDateString();

function Expiry({ value, now }: { value?: string | null; now: number }) {
  if (!value) return <small>{msg('长期有效', 'No expiry')}</small>;
  const date = new Date(value);
  const expired = date.getTime() <= now;
  return (
    <small className={expired ? 'is-expired' : undefined}>
      {expired ? msg('已过期', 'Expired') : msg('到期时间', 'Expires')}{' '}
      <time dateTime={value}>{date.toLocaleString()}</time>
    </small>
  );
}

export default function ApiTokens() {
  const [list, setList] = useState<TokenList | null>(null);
  const [name, setName] = useState('');
  const [days, setDays] = useState('');
  const [made, setMade] = useState<(Token & { token: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const load = () =>
    accountCall<TokenList>('/tokens').then(setList, (problem: Error) => setError(problem.message));
  useEffect(() => {
    void load();
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Older servers silently ignore unknown request fields. Offer an expiry only if supported.
  const canCreate = list && list.can_create !== false;
  const max = list?.max_days;
  const limit = max ?? 36_500;
  const invalid = days !== '' && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > limit);
  const create = async () => {
    if (!canCreate || busy || invalid) return;
    setBusy(true);
    setError('');
    try {
      const reply = await accountCall<Token & { token: string }>('/tokens', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || msg('我的令牌', 'My token'),
          ...(max !== undefined && days && { expires_in_days: Number(days) }),
        }),
      });
      setMade(reply);
      setName('');
      setDays('');
      await load();
    } catch (problem) {
      if ((problem as { code?: string })?.code === 'SELF_SERVICE_TOKENS_DISABLED')
        setList(current => current && { ...current, can_create: false });
      else setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: number) => {
    setError('');
    try {
      await accountCall('/tokens/' + id, { method: 'DELETE' });
      setMade(current => (current?.id === id ? null : current));
      await load();
    } catch (problem) {
      setError((problem as Error).message);
    }
  };

  return (
    <div className="fo-account-tokens">
      <strong>{msg('API 令牌', 'API tokens')}</strong>
      <small>
        {msg(
          `脚本或插件可用令牌以你的身份生成、渲染和修改项目。接口地址 ${location.origin}/api/v1，文档见 /api/v1/openapi.json。`,
          `Scripts and plugins can generate, render and edit your projects as you. API at ${location.origin}/api/v1, docs at /api/v1/openapi.json.`,
        )}
      </small>
      {list && !canCreate && (
        <small>
          {msg(
            '管理员已关闭自助创建 API 令牌。你仍可查看或删除已有令牌。如需新令牌，请联系管理员。',
            'Self-service token creation is disabled. You can still view or delete existing tokens. Contact your administrator for a new token.',
          )}
        </small>
      )}
      {made && (
        <div className="fo-account-token-made" role="status">
          <small>{msg('只显示这一次，请现在复制保存。', 'Shown only once. Copy it now.')}</small>
          <Expiry value={made.expires_at} now={now} />
          <code>{made.token}</code>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(made.token)}>
            {msg('复制', 'Copy')}
          </button>
        </div>
      )}
      {list?.tokens.length ? (
        <ul>
          {list.tokens.map(token => (
            <li key={token.id}>
              <div>
                <span>{token.name}</span>
                <small>
                  {msg('创建于', 'Created')} {day(token.created_at)}
                  {token.used_at
                    ? ` · ${msg('最近使用', 'Last used')} ${day(token.used_at)}`
                    : ` · ${msg('还没用过', 'Never used')}`}
                </small>
              </div>
              <Expiry value={token.expires_at} now={now} />
              <button type="button" onClick={() => void remove(token.id)}>
                {msg('删除', 'Delete')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {canCreate && (
        <div
          className="fo-account-token-new"
          onKeyDown={event => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              void create();
            }
          }}
        >
          <label>
            {msg('令牌名称', 'Token name')}
            <input
              value={name}
              maxLength={60}
              placeholder={msg('如“剪辑脚本”', 'e.g. "Edit script"')}
              onChange={event => setName(event.target.value)}
            />
          </label>
          {max !== undefined && (
            <label>
              {msg('有效期（天）', 'Lifetime (days)')}
              <input
                inputMode="numeric"
                value={days}
                aria-invalid={invalid}
                placeholder={
                  max
                    ? msg(`默认 ${max} 天（上限）`, `Default and max ${max}`)
                    : msg('默认长期有效', 'No expiry by default')
                }
                onChange={event => setDays(event.target.value)}
              />
            </label>
          )}
          <button type="button" disabled={busy || invalid} onClick={() => void create()}>
            {msg('创建令牌', 'Create token')}
          </button>
        </div>
      )}
      {canCreate && invalid && (
        <small role="alert">
          {msg(`请输入 1 到 ${limit} 之间的整数。`, `Enter a whole number from 1 to ${limit}.`)}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
