import { useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { SignIn } from '../../shell/settings/AccountSection';
import {
  accountCall,
  accountSnapshot,
  logout,
  subscribeAccount,
} from '../../shell/settings/account';
import './join-invitation.css';

const KEY = 'frameout-pending-invitation';

// The token lives in a URL fragment, never the request path. A sign-in may reload the page
// or visit the company identity provider before returning to this tab.
export function invitation() {
  const link = /^#\/join\/([\w-]{43})$/.exec(location.hash)?.[1];
  if (link) {
    sessionStorage.setItem(KEY, link);
    history.replaceState(null, '', location.pathname);
    return link;
  }
  if (!location.hash || location.hash === '#/projects') return sessionStorage.getItem(KEY);
  return null;
}

function leave() {
  sessionStorage.removeItem(KEY);
  history.replaceState(null, '', '#/projects');
  location.reload();
}

export function JoinInvitation({ token }: { token: string }) {
  const { signedIn, view } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const [joined, setJoined] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function accept() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const team = await accountCall<{ name: string }>('/teams/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      sessionStorage.removeItem(KEY);
      setJoined(team.name);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : msg('加入失败', 'Could not join'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="fo-studio fo-join">
      <section className="fo-account">
        <strong className="fo-join-brand">FRAMEOUT</strong>
        <h1>
          {joined
            ? msg('已加入「' + joined + '」', 'Joined ' + joined)
            : msg('加入团队', 'Join the team')}
        </h1>
        {!joined && (
          <>
            <p>
              {msg(
                '请使用收到邀请的邮箱登录。首次使用帧外，请先注册，再确认加入团队。',
                'Sign in with the invited email address. New here? Create an account first, then confirm to join.',
              )}
            </p>
            {!signedIn ? (
              <SignIn />
            ) : (
              <>
                <div className="fo-account-me">
                  <strong>{view?.email}</strong>
                  <button type="button" disabled={busy} onClick={() => void logout()}>
                    {msg('切换账号', 'Switch accounts')}
                  </button>
                </div>
                <button
                  className="is-primary"
                  type="button"
                  disabled={busy || !view}
                  onClick={() => void accept()}
                >
                  {busy ? msg('正在加入…', 'Joining…') : msg('确认加入团队', 'Confirm and join')}
                </button>
              </>
            )}
            {error && <small role="alert">{error}</small>}
          </>
        )}
        <button type="button" disabled={busy} onClick={leave}>
          {joined ? msg('打开项目', 'Open projects') : msg('暂不加入', 'Not now')}
        </button>
      </section>
    </main>
  );
}
