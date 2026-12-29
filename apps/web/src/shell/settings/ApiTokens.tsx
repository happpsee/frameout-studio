// Personal API tokens on a self-hosted server: let other programs (scripts, the agent plugin)
// generate, render and edit this person's projects through the engine API, without a page open.
import { useCallback, useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from './account';

type Token = {
  id: number;
  name: string;
  created_at: string;
  used_at: string | null;
  expires_at?: string | null;
};
type TokenList = {
  tokens: Token[];
  max_days?: number | null;
  can_create?: boolean;
  max_tokens?: number | null;
  server_time?: string | null;
};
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

function useTokenList() {
  const [list, setList] = useState<TokenList | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const offset = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const next = await accountCall<TokenList>('/tokens', { signal });
      if (signal?.aborted) return;
      // Use the issuing server's clock for both the rows and the count. A user's wall
      // clock can be wrong, and can change while this dialog stays open.
      const server = Date.parse(next.server_time ?? '');
      const time = Number.isFinite(server) ? server : Date.now();
      offset.current = time - performance.now();
      setNow(time);
      setList(next);
      return true;
    } catch (problem) {
      if (!signal?.aborted) setError((problem as Error).message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const initial = new AbortController();
    void load(initial.signal);
    const timer = setInterval(() => setNow(offset.current + performance.now()), 60_000);
    return () => {
      initial.abort();
      clearInterval(timer);
    };
  }, [load]);
  return { list, setList, error, setError, now, loading, load };
}

function Capacity({
  list,
  now,
  busy,
  refresh,
}: {
  list: TokenList;
  now: number;
  busy: boolean;
  refresh: () => void;
}) {
  const limit = list.max_tokens;
  if (!limit || !Number.isSafeInteger(limit) || limit < 1) return null;
  const active = list.tokens.filter(
    token => !token.expires_at || Date.parse(token.expires_at) > now,
  );
  const free = limit - active.length;
  const needed = 1 - free;
  const expiring = active.some(token => token.expires_at);
  const label =
    free === 0
      ? msg('已达上限', 'Limit reached')
      : free < 0
        ? msg(`超出上限 ${-free} 个`, `${-free} over limit`)
        : msg(`剩余 ${free} 个名额`, free === 1 ? '1 slot left' : `${free} slots left`);
  return (
    <div className={free <= 0 ? 'fo-token-capacity is-full' : 'fo-token-capacity'}>
      <div aria-live="polite">
        <strong>
          {msg(`有效令牌 ${active.length} / ${limit}`, `Active tokens ${active.length} / ${limit}`)}
        </strong>
        <span className="fo-token-usage" aria-hidden="true">
          <i style={{ width: `${Math.min(100, (active.length * 100) / limit)}%` }} />
        </span>
        <span>{label}</span>
        <button type="button" onClick={refresh} disabled={busy}>
          {msg('刷新令牌', 'Refresh tokens')}
        </button>
      </div>
      {free <= 0 && list.can_create !== false && (
        <small>
          {msg(
            `创建新令牌需释放 ${needed} 个名额。请删除不用的有效令牌${expiring ? '，或等待令牌到期' : ''}。`,
            `To create a token, free ${needed} ${needed === 1 ? 'slot' : 'slots'} by deleting active tokens${expiring ? ' or waiting for them to expire' : ''}.`,
          )}
        </small>
      )}
    </div>
  );
}

function TokenRows({
  list,
  now,
  busy,
  remove,
}: {
  list: TokenList;
  now: number;
  busy: boolean;
  remove: (id: number) => void;
}) {
  if (!list.tokens.length) return null;
  return (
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
          <button type="button" disabled={busy} onClick={() => remove(token.id)}>
            {msg('删除', 'Delete')}
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function ApiTokens() {
  const { list, setList, error, setError, now, loading, load } = useTokenList();
  const [name, setName] = useState('');
  const [days, setDays] = useState('');
  const [made, setMade] = useState<(Token & { token: string }) | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = loading || saving;

  // Older servers silently ignore unknown request fields. Offer an expiry only if supported.
  const canCreate = list && list.can_create !== false;
  const max = list?.max_days;
  const limit = max ?? 36_500;
  const invalid = days !== '' && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > limit);
  const create = async () => {
    if (!canCreate || busy || invalid) return;
    setSaving(true);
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
      const code = (problem as { code?: string })?.code;
      if (code === 'SELF_SERVICE_TOKENS_DISABLED') {
        setList(current => current && { ...current, can_create: false });
      } else if (code === 'TOO_MANY_TOKENS' && list.max_tokens) {
        // Another device can take or release a slot at any time. Never replay the POST.
        const updated = await load();
        setError(
          updated
            ? msg(
                '提交时已达令牌上限，未创建令牌。列表已刷新。',
                'The token limit was reached. No token was created. The list has been refreshed.',
              )
            : msg(
                '已达令牌上限，未创建令牌。请稍后刷新列表。',
                'The token limit was reached. No token was created. Refresh the list later.',
              ),
        );
      } else setError((problem as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: number) => {
    if (busy) return;
    setSaving(true);
    setError('');
    try {
      await accountCall('/tokens/' + id, { method: 'DELETE' });
      setMade(current => (current?.id === id ? null : current));
      setList(
        current =>
          current && { ...current, tokens: current.tokens.filter(token => token.id !== id) },
      );
      await load();
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSaving(false);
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
      {list && <Capacity list={list} now={now} busy={busy} refresh={() => void load()} />}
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
      {list && <TokenRows list={list} now={now} busy={busy} remove={id => void remove(id)} />}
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
