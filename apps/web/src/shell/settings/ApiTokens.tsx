// Personal API tokens on a self-hosted server: let other programs (scripts, the agent plugin)
// generate, render and edit this person's projects through the engine API, without a page open.
import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from './account';

type Token = { id: number; name: string; created_at: string; used_at: string | null };
const day = (iso: string) => new Date(iso).toLocaleDateString();

export default function ApiTokens() {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    accountCall<{ tokens: Token[] }>('/tokens').then(
      reply => setTokens(reply.tokens),
      (problem: Error) => setError(problem.message),
    );
  useEffect(() => void load(), []);

  const create = async () => {
    setError('');
    try {
      const reply = await accountCall<Token & { token: string }>('/tokens', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() || msg('我的令牌', 'My token') }),
      });
      setMade(reply.token);
      setName('');
      await load();
    } catch (problem) {
      setError((problem as Error).message);
    }
  };
  const remove = async (id: number) => {
    setError('');
    await accountCall(`/tokens/${id}`, { method: 'DELETE' }).catch((problem: Error) =>
      setError(problem.message),
    );
    await load();
  };

  return (
    <div className="fo-account-tokens">
      <strong>{msg('API 令牌', 'API tokens')}</strong>
      <small>
        {msg(
          `给脚本或 Claude 插件用：以你的身份生成、渲染、修改项目。接口地址 ${location.origin}/api/v1，文档见 /api/v1/openapi.json。`,
          `For scripts or the Claude plugin: generate, render and edit your projects as you. API at ${location.origin}/api/v1; see /api/v1/openapi.json.`,
        )}
      </small>
      {made && (
        <div className="fo-account-token-made" role="status">
          <small>{msg('只显示这一次，请现在复制保存：', 'Shown only once. Copy it now:')}</small>
          <code>{made}</code>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(made)}>
            {msg('复制', 'Copy')}
          </button>
        </div>
      )}
      {tokens?.length ? (
        <ul>
          {tokens.map(token => (
            <li key={token.id}>
              <span>{token.name}</span>
              <small>
                {msg('创建于', 'Created')} {day(token.created_at)}
                {token.used_at
                  ? ` · ${msg('最近使用', 'Last used')} ${day(token.used_at)}`
                  : ` · ${msg('还没用过', 'Never used')}`}
              </small>
              <button type="button" onClick={() => void remove(token.id)}>
                {msg('删除', 'Delete')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="fo-account-token-new">
        <input
          value={name}
          maxLength={60}
          placeholder={msg('令牌名称，如“剪辑脚本”', 'Name, e.g. "Edit script"')}
          aria-label={msg('令牌名称', 'Token name')}
          onChange={event => setName(event.target.value)}
        />
        <button type="button" onClick={() => void create()}>
          {msg('创建令牌', 'Create token')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
