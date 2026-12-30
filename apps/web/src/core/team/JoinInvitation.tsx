import { useEffect, useState, useSyncExternalStore } from 'react';
import { getLocale, msg } from '../../i18n';
import { SignIn } from '../../shell/settings/AccountSection';
import type { OidcConfig } from '../../shell/settings/oidc';
import {
  accountCall,
  accountSnapshot,
  logout,
  refreshAccount,
  subscribeAccount,
} from '../../shell/settings/account';
import './join-invitation.css';

const KEY = 'frameout-pending-invitation';
const LINK = /^[\w-]{43}$/;
let inMemory: string | null = null;

// A sign-in can reload the page or visit the company's identity provider. Only this tab
// should remember the invitation. If storage is blocked, keep it for this page alone.
export function invitation() {
  const link = /^#\/join\/([\w-]{43})$/.exec(location.hash)?.[1];
  if (link) {
    history.replaceState(null, '', location.pathname);
    try {
      sessionStorage.setItem(KEY, link);
      inMemory = null;
    } catch {
      inMemory = link;
    }
    return link;
  }
  if (location.hash && location.hash !== '#/projects') return null;
  try {
    const saved = inMemory || sessionStorage.getItem(KEY);
    return saved && LINK.test(saved) ? saved : null;
  } catch {
    return inMemory;
  }
}

function clearInvitation() {
  inMemory = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Signing in and joining still work without browser storage.
  }
}

function leave() {
  clearInvitation();
  history.replaceState(null, '', '#/projects');
  location.reload();
}

type Preview = { name: string; expires_at: string };
type Problem = 'full' | 'email' | 'domain' | 'invalid' | 'session' | 'retry';
type State = Preview | Problem | 'legacy' | 'loading';

function failure(error: unknown, preview = false): Problem | 'legacy' {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (code === 'TEAM_FULL') return 'full';
  if (code === 'INVITE_EMAIL') return 'email';
  if (code === 'INVITE_DOMAIN_BLOCKED') return 'domain';
  if (code === 'INVALID_INVITE') return 'invalid';
  if (code === 'NEEDS_SIGN_IN' || code === 'SESSION_REQUIRED') return 'session';
  // Old account services have the accept route only. An invalid invite is also a 404.
  if (preview && code === undefined && (status === 404 || status === 405)) return 'legacy';
  return 'retry';
}

const hint = (problem: Problem) =>
  ({
    full: msg(
      '团队已满。请联系团队创建者，等有空余名额后再重试。',
      'This team is full. Contact the team owner and try again when a spot opens up.',
    ),
    email: msg(
      '当前账号与邀请不符。请切换到收到邀请的邮箱。',
      'Switch to the account that received this invitation.',
    ),
    domain: msg(
      '当前邮箱域名暂不允许加入团队，请联系管理员。',
      'Your email domain is not currently allowed to join teams. Contact your administrator.',
    ),
    invalid: msg(
      '邀请已过期或失效。请联系团队创建者重新邀请。',
      'This invitation has expired or is no longer valid. Ask the team owner for a new invitation.',
    ),
    session: msg(
      '请切换账号，使用收到邀请的邮箱重新登录。',
      'Switch accounts and sign in again with the invited email address.',
    ),
    retry: msg(
      '暂时无法核实邀请。请检查网络后重试。',
      'Could not verify this invitation. Check your connection and try again.',
    ),
  })[problem];

function post<T>(action: 'preview' | 'accept', token: string, signal?: AbortSignal) {
  return accountCall<T>('/teams/invitations/' + action, {
    method: 'POST',
    body: JSON.stringify({ token }),
    redirect: 'error',
    signal,
  });
}

function Details({ preview }: { preview: Preview }) {
  return (
    <div className="fo-join-details">
      <span>{msg('团队名称', 'Team name')}</span>
      <strong dir="auto">{preview.name}</strong>
      <span>{msg('邀请到期时间', 'Invitation expires')}</span>
      <time dateTime={preview.expires_at}>
        {new Date(preview.expires_at).toLocaleString(getLocale(), {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZoneName: 'short',
        })}
      </time>
    </div>
  );
}

function Review({ token, email }: { token: string; email: string }) {
  const [state, setState] = useState<State>('loading');
  const [attempt, setAttempt] = useState(0);
  const [joined, setJoined] = useState('');
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setState('retry');
    }, 15_000);
    void post<Preview>('preview', token, controller.signal)
      .then(
        reply => {
          if (controller.signal.aborted) return;
          setState(
            typeof reply?.name === 'string' &&
              reply.name.trim() &&
              typeof reply.expires_at === 'string' &&
              Number.isFinite(Date.parse(reply.expires_at))
              ? reply
              : 'retry',
          );
        },
        error => {
          if (!controller.signal.aborted) setState(failure(error, true));
        },
      )
      .finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [token, attempt]);

  const deadline = typeof state === 'object' ? Date.parse(state.expires_at) : Infinity;
  useEffect(() => {
    if (!Number.isFinite(deadline) || joined) return;
    let timer: number;
    function check() {
      window.clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) setState('invalid');
      else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [deadline, joined]);

  async function accept() {
    if (switching || busy || accountSnapshot().view?.email !== email) return;
    if (deadline <= Date.now()) return setState('invalid');
    setBusy(true);
    try {
      const team = await post<{ name: string }>('accept', token);
      if (accountSnapshot().view?.email !== email) return;
      if (typeof team?.name !== 'string' || !team.name.trim()) return setState('retry');
      clearInvitation();
      setJoined(team.name);
    } catch (error) {
      setState(failure(error));
    } finally {
      setBusy(false);
    }
  }
  if (switching)
    return (
      <>
        <p role="status">{msg('正在切换账号…', 'Switching accounts…')}</p>
        <button type="button" onClick={leave}>
          {msg('暂不加入', 'Not now')}
        </button>
      </>
    );
  if (joined)
    return (
      <>
        <h1>{msg('已加入「' + joined + '」', 'Joined ' + joined)}</h1>
        <button type="button" className="is-primary" onClick={leave}>
          {msg('打开项目', 'Open projects')}
        </button>
      </>
    );
  const ready = state === 'legacy' || (typeof state === 'object' && deadline > Date.now());
  return (
    <>
      <h1>{msg('加入团队', 'Join the team')}</h1>
      <div className="fo-account-me">
        <strong>{email}</strong>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setSwitching(true);
            void logout().finally(() => setSwitching(false));
          }}
        >
          {msg('切换账号', 'Switch accounts')}
        </button>
      </div>
      {typeof state === 'object' ? (
        <Details preview={state} />
      ) : state === 'loading' ? (
        <p role="status">{msg('正在核实邀请…', 'Checking invitation…')}</p>
      ) : state === 'legacy' ? (
        <p>
          {msg(
            '旧版服务器无法预览团队信息。请核对邀请邮件后再确认加入。',
            'This older server cannot preview the team. Check your invitation email before joining.',
          )}
        </p>
      ) : (
        <p role="alert">{hint(state)}</p>
      )}
      {(state === 'retry' || state === 'full') && (
        <button
          type="button"
          onClick={() => {
            setState('loading');
            setAttempt(value => value + 1);
          }}
        >
          {msg('重试', 'Retry')}
        </button>
      )}
      {ready && (
        <button className="is-primary" type="button" disabled={busy} onClick={() => void accept()}>
          {busy ? msg('正在加入…', 'Joining…') : msg('确认加入团队', 'Confirm and join')}
        </button>
      )}
      <button type="button" disabled={busy} onClick={leave}>
        {msg('暂不加入', 'Not now')}
      </button>
    </>
  );
}

function signInHint({ only, enabled, provisioning_disabled }: OidcConfig) {
  if (!only)
    return msg(
      '请使用收到邀请的邮箱登录。首次使用帧外，请先注册，再确认加入团队。',
      'Sign in with the invited email address. New here? Create an account first, then confirm to join.',
    );
  if (enabled && !provisioning_disabled)
    return msg(
      '请使用收到邀请的邮箱登录。首次使用帧外，请用同一邮箱的企业账号登录。',
      'Sign in with the invited email address. If you’re new to FRAMEOUT, use your company account with that email.',
    );
  return msg(
    '请使用收到邀请的邮箱登录。还没有账号且注册入口未开放时，请联系管理员。',
    'Sign in with the invited email address. If you don’t have an account and registration is closed, contact your administrator.',
  );
}

export function JoinInvitation({ token }: { token: string }) {
  const { signedIn, view } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  return (
    <main className="fo-studio fo-join">
      <section className="fo-account">
        <strong className="fo-join-brand">FRAMEOUT</strong>
        {signedIn && view ? (
          <Review
            key={JSON.stringify([view.id, view.email, token])}
            token={token}
            email={view.email}
          />
        ) : (
          <>
            <h1>{msg('加入团队', 'Join the team')}</h1>
            {signedIn ? (
              <>
                <p role="status">
                  {msg(
                    '正在读取账号。如果没有响应，请重试。',
                    'Loading account. If it takes too long, try again.',
                  )}
                </p>
                <button type="button" onClick={() => void refreshAccount()}>
                  {msg('重试', 'Retry')}
                </button>
                <button type="button" onClick={() => void logout()}>
                  {msg('切换账号', 'Switch accounts')}
                </button>
              </>
            ) : (
              <>
                {inMemory === token && (
                  <p role="status">
                    {msg(
                      '浏览器无法保存邀请。如果登录后页面跳转，请重新打开邮件里的邀请链接。',
                      'Your browser cannot save this invitation. If sign-in redirects you, reopen the link in your email.',
                    )}
                  </p>
                )}
                <SignIn hint={signInHint} />
              </>
            )}
            <button type="button" onClick={leave}>
              {msg('暂不加入', 'Not now')}
            </button>
          </>
        )}
      </section>
    </main>
  );
}
