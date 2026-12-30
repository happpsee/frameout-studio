// 帧外账号 in API 设置: sign in (or up), see the balance, and choose for each capability whether
// it is paid with the user's own key or from the account. Choices apply at once.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatYuan } from '../../core/generation/pricing';
import { msg } from '../../i18n';
import {
  ACCOUNT_VIDEO_SERVICES,
  accountSnapshot,
  accountVideoLabel,
  CAPABILITIES,
  capabilityLabel,
  customVideoOf,
  login,
  logout,
  refreshAccount,
  register,
  setAccountVideo,
  setSource,
  sourcesOf,
  subscribeAccount,
  type Source,
} from './account';
import { oidcConfig, startOidc, type OidcConfig } from './oidc';
import ApiTokens from './ApiTokens';
import CustomVideoImport from './CustomVideoImport';
import { isDesktop } from '../../platform';
import { canRememberKeys } from './secrets';
import ServiceKey from './ServiceKey';
import FilmShares from './FilmShares';
import { PaymentChoice } from '../../core/team/ProjectPayment';
import TopUp from './TopUp';
import { serverKeepsWork, usesServerStorage } from '../../core/project/server-storage';
import { browserProjectsToUpload, uploadBrowserProjects } from '../../core/project/upload-local';
import './account.css';

const sourceLabel = (source: Source) =>
  customVideoOf(source)?.label ??
  (
    {
      own: msg('自己的 Key', 'My key'),
      account: msg('帧外账号', 'Account'),
      wan: msg('阿里云万相', 'Alibaba Wan'),
      kling: msg('可灵', 'Kling'),
      minimax: msg('海螺', 'Hailuo'),
      vidu: 'Vidu',
      deepseek: 'DeepSeek',
    } as Record<string, string>
  )[source] ??
  // An operator's service the server no longer has.
  msg('已移除的服务', 'Removed service');

export function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { problem } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const [oidc, setOidc] = useState<OidcConfig | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void oidcConfig().then(
      found => live && setOidc(found),
      () => live && setOidc(null),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) && password.length >= 8;
  const go = (action: typeof login) => {
    setBusy(true);
    setError('');
    action(email, password, remember)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : msg('没能登录', 'Could not sign in')),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div
      className="fo-account-sign"
      onKeyDown={event => {
        // This sits inside the settings form: Enter signs in, it does not save the settings.
        if (
          event.key === 'Enter' &&
          event.target instanceof HTMLInputElement &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          if (ready && !busy) go(login);
        }
      }}
    >
      {oidc === undefined && (
        <small role="status">{msg('正在获取登录方式…', 'Checking sign-in options…')}</small>
      )}
      {oidc === null && (
        <div className="fo-account-actions">
          <small role="alert">
            {msg('暂时无法获取登录方式。', 'Sign-in options are unavailable.')}
          </small>
          <button
            type="button"
            onClick={() => {
              setOidc(undefined);
              setAttempt(value => value + 1);
            }}
          >
            {msg('重试', 'Retry')}
          </button>
        </div>
      )}
      {oidc?.password_disabled && oidc.web_sign_in_url && (
        <small role="status" className="fo-account-web-login">
          {msg(
            `此站点仅支持企业账号登录。请在浏览器中打开 ${oidc.web_sign_in_url} 使用网页版。`,
            `This site requires company sign-in. Open ${oidc.web_sign_in_url} in a browser to use the web app.`,
          )}
        </small>
      )}
      {oidc?.enabled && (
        <div className="fo-account-actions">
          <button type="button" className="is-primary" onClick={startOidc}>
            {msg('用企业账号登录', 'Sign in with company account')}
            {oidc.name && msg(`（${oidc.name}）`, ` (${oidc.name})`)}
          </button>
        </div>
      )}
      {oidc && !oidc.password_disabled && (
        <>
          <label>
            <span>{msg('邮箱', 'Email')}</span>
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          </label>
          <label>
            <span>{msg('密码（至少 8 位）', 'Password (8 characters or more)')}</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
          </label>
          {canRememberKeys() && (
            <label className="fo-account-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={e => setRemember(e.target.checked)}
              />
              {msg('在这台电脑上保持登录', 'Stay signed in on this computer')}
            </label>
          )}
          <div className="fo-account-actions">
            <button
              type="button"
              className={oidc?.enabled ? undefined : 'is-primary'}
              disabled={!ready || busy}
              onClick={() => go(login)}
            >
              {busy ? msg('请稍候…', 'Please wait…') : msg('登录', 'Sign in')}
            </button>
            {!oidc?.only && (
              <button type="button" disabled={!ready || busy} onClick={() => go(register)}>
                {msg('注册新账号', 'Create an account')}
              </button>
            )}
          </div>
        </>
      )}
      {(error || problem) && <small role="alert">{error || problem}</small>}
    </div>
  );
}

/** Projects made in this browser before signing in, copied to the server on request. */
function UploadBrowserProjects() {
  const [count] = useState(browserProjectsToUpload);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  if (count === null)
    return (
      <small role="alert">
        {msg(
          '无法读取项目列表，暂时不能上传浏览器项目。',
          'Could not read the project list. Browser uploads are unavailable.',
        )}
      </small>
    );
  if (!count) return null;
  const upload = async () => {
    setBusy(true);
    try {
      const copied = await uploadBrowserProjects((done, total) =>
        setStatus(msg(`正在上传 ${done}/${total}…`, `Uploading ${done}/${total}…`)),
      );
      setStatus(msg(`已上传 ${copied} 个项目`, `Uploaded ${copied} projects`));
      // The project list on the page is read at start: show the new ones.
      history.replaceState(null, '', '#/projects');
      location.reload();
    } catch (error) {
      setStatus((error as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="fo-account-upload">
      <button type="button" disabled={busy} onClick={() => void upload()}>
        {msg(
          `把这台浏览器里的项目传到服务器（${count} 个）`,
          `Upload this browser’s projects to the server (${count})`,
        )}
      </button>
      {status && <small role="status">{status}</small>}
    </div>
  );
}

export default function AccountSection() {
  const { view, sources, accountVideo, signedIn, rememberFailed } = useSyncExternalStore(
    subscribeAccount,
    accountSnapshot,
  );
  const customVideo = customVideoOf(sources.video);
  return (
    <section className="fo-account" aria-labelledby="fo-account-heading">
      <header>
        <strong id="fo-account-heading">{msg('帧外账号', 'FRAMEOUT account')}</strong>
        <span>
          {msg(
            '不想自己申请 Key？登录帧外账号，用余额付费。每项能力可以分别选：用自己的 Key，或者用帧外账号。',
            'No key of your own? Sign in and pay from a balance. Each capability can use your own key or the account.',
          )}
        </span>
      </header>
      {signedIn && view ? (
        <div className="fo-account-me">
          <span>{view.email}</span>
          <strong>
            {msg('余额', 'Balance')} {formatYuan(view.balanceFen / 100)}
          </strong>
          <button type="button" onClick={() => void refreshAccount()}>
            {msg('刷新', 'Refresh')}
          </button>
          <button type="button" onClick={() => void logout()}>
            {msg('退出', 'Sign out')}
          </button>
        </div>
      ) : (
        <SignIn />
      )}
      {signedIn && rememberFailed && (
        <small role="alert">
          {msg(
            '已登录，但未能在本机保存登录状态。下次启动时请重新登录。',
            'You’re signed in, but this device couldn’t save your session. Sign in again next time.',
          )}
        </small>
      )}
      {signedIn && view && <TopUp />}
      {signedIn && view && <FilmShares key={view.email} />}
      {signedIn && view && <PaymentChoice />}
      {serverKeepsWork() && (
        <small className="fo-account-storage">
          {usesServerStorage()
            ? msg(
                '项目和素材存在这台服务器上，换电脑登录也能看到。这台浏览器里原来的项目还在本机，退出登录后可见。',
                'Projects and media are kept on this server and follow you to any computer. Projects made in this browser before stay here; sign out to see them.',
              )
            : msg(
                '登录后，项目和素材会存到这台服务器上，换电脑也能接着做。',
                'Sign in and your projects and media are kept on this server, on any computer.',
              )}
        </small>
      )}
      {signedIn && view && usesServerStorage() && <UploadBrowserProjects />}
      {signedIn && view && usesServerStorage() && <ApiTokens />}
      <ul
        className="fo-account-sources"
        aria-label={msg('每项能力用什么付费', 'How each capability is paid')}
      >
        {CAPABILITIES.map(capability => (
          <li key={capability}>
            <span>{capabilityLabel(capability)}</span>
            <div role="radiogroup" aria-label={capabilityLabel(capability)}>
              {sourcesOf(capability).map(source => (
                <button
                  key={source}
                  type="button"
                  role="radio"
                  aria-checked={sources[capability] === source}
                  onClick={() => setSource(capability, source)}
                >
                  {sourceLabel(source)}
                </button>
              ))}
            </div>
          </li>
        ))}
        {sources.video === 'account' && (
          <li>
            <span>{msg('帧外账号生成视频用', 'Account videos are made with')}</span>
            <div
              role="radiogroup"
              aria-label={msg('帧外账号生成视频用', 'Account videos are made with')}
            >
              {ACCOUNT_VIDEO_SERVICES.map(service => (
                <button
                  key={service}
                  type="button"
                  role="radio"
                  aria-checked={accountVideo === service}
                  onClick={() => setAccountVideo(service)}
                >
                  {accountVideoLabel(service)}
                </button>
              ))}
            </div>
          </li>
        )}
      </ul>
      {sources.video === 'wan' && <ServiceKey service="wan" />}
      {sources.video === 'kling' && <ServiceKey service="kling" />}
      {sources.video === 'minimax' && <ServiceKey service="minimax" />}
      {sources.video === 'vidu' && <ServiceKey service="vidu" />}
      {customVideo && (
        <ServiceKey
          key={JSON.stringify([customVideo.id, customVideo.baseUrl, customVideo.authScheme])}
          service={customVideo}
        />
      )}
      {isDesktop() && <CustomVideoImport onImported={id => setSource('video', `manifest:${id}`)} />}
      {sources.director === 'deepseek' && <ServiceKey service="deepseek" />}
      {sources.voice === 'account' && (
        <small>
          {msg(
            '配音和试听按句扣费，每句向上取整到分。录音识别仍需自己的豆包语音 Key。',
            'Voice acting and previews are billed per line, rounded up to the nearest ¥0.01. Transcription still needs your own key.',
          )}
        </small>
      )}
      {signedIn &&
        (sources.image === 'account' ||
          sources.video === 'account' ||
          sources.director === 'account') && (
          <small role="status">
            {view?.modelMarkup
              ? msg(
                  `账号模型计价倍率 ×${view.modelMarkup}，每次调用向上取整到分。自有 Key 不受影响。`,
                  `Account model prices use a ×${view.modelMarkup} multiplier, rounded up to ¥0.01 per call. Your own keys are unaffected.`,
                )
              : msg(
                  '暂时无法获取账号模型报价。请刷新余额或联系管理员确认价格。',
                  'Account model prices are unavailable. Refresh your balance or check with your administrator.',
                )}
          </small>
        )}
      <small>
        {msg(
          '用帧外账号时，图片和 AI 导演使用火山方舟，视频使用上面选的服务，生成成功才扣视频费用。精剪仍需自己的火山引擎账号。',
          'With the account, images and the director use Volcano Ark. Videos use the selected service and are charged only on success. Fine cut still needs your own Volcengine account.',
        )}
      </small>
    </section>
  );
}
