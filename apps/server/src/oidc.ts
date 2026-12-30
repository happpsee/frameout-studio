// 企业账号登录 (OpenID Connect), as the browser sees it. The account backend talks to the identity
// provider; here the browser is sent there and back. The state is also kept in a short cookie, so
// a sign-in started in one browser cannot be finished in another. The sign-in that comes back is
// handed to the page through a one-minute cookie, never in the address.
import express, { type Request, type Response, type Router } from 'express';
import type { Settings } from './config.ts';
import { ACCOUNT_PATH, backend } from './account.ts';
import { failure, send, type FetchImpl } from './relay.ts';

export const OIDC_PATH = `${ACCOUNT_PATH}/oidc`;
const STATE_COOKIE = 'fo_oidc_state';
const SIGNED_COOKIE = 'fo_oidc_signed';
const DONE = '/?signin=oidc';
const FAILED = '/?signin=oidc-failed';

function readCookie(req: Request, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return '';
}

const cookieOptions = (req: Request, minutes: number) => ({
  httpOnly: true,
  // Lax: the cookie must come along when the identity provider sends the browser back.
  sameSite: 'lax' as const,
  path: OIDC_PATH,
  maxAge: minutes * 60_000,
  secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
});

/** Reads a cookie and removes it: each is used once. */
function takeCookie(req: Request, res: Response, name: string) {
  res.clearCookie(name, { path: OIDC_PATH });
  return readCookie(req, name);
}

/** The desktop sidecar has no browser callback on the company site. Mirror its password
 * restrictions without forwarding local credentials or offering a redirect that cannot finish. */
async function desktopPolicy(site: string | null, fetchImpl: FetchImpl) {
  const off = { enabled: false, name: '', only: false };
  if (!site) return off;
  const answer = await fetchImpl(site + OIDC_PATH + '/config', {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (answer.status === 404) return off;
  if (!answer.ok) throw new Error('Sign-in settings unavailable');
  const config = (await answer.json()) as {
    enabled?: boolean;
    only?: boolean;
    password_disabled?: boolean;
    provisioning_disabled?: boolean;
  };
  if (typeof config?.enabled !== 'boolean') throw new Error('Invalid sign-in settings');
  const strict = config.password_disabled === true;
  return {
    ...off,
    only: strict || config.only === true,
    password_disabled: strict,
    ...(config.provisioning_disabled === true && { provisioning_disabled: true }),
    ...(strict && { web_sign_in_url: site }),
  };
}

export function oidcRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  const ask = (method: string, path: string, o?: { body?: unknown; authorization?: string }) =>
    backend(settings, fetchImpl, method, path, o);

  /** Whether the page shows 「用企业账号登录」, and whether sign-up with a password is off. */
  router.get('/config', async (_req, res) => {
    try {
      if (!settings.accountApi)
        return void res.json(await desktopPolicy(settings.cloudUrl, fetchImpl));
      const answer = await ask('GET', '/oidc/config');
      res.status(answer.status).json(await answer.json());
    } catch {
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试'));
    }
  });

  router.get('/start', async (req, res) => {
    if (!settings.accountApi) return void res.redirect(303, FAILED);
    try {
      const answer = await ask('POST', '/oidc/start');
      if (!answer.ok) return void res.redirect(303, FAILED);
      const { url, state } = (await answer.json()) as { url: string; state: string };
      res.cookie(STATE_COOKIE, state, cookieOptions(req, 10)).redirect(303, url);
    } catch {
      res.redirect(303, FAILED);
    }
  });

  router.get('/callback', async (req, res) => {
    const expected = takeCookie(req, res, STATE_COOKIE);
    const { state, code } = req.query;
    if (
      !settings.accountApi ||
      typeof state !== 'string' ||
      typeof code !== 'string' ||
      !expected ||
      state !== expected
    )
      return void res.redirect(303, FAILED);
    try {
      const answer = await ask('POST', '/oidc/callback', { body: { state, code } });
      if (!answer.ok) {
        // Old clients recognize signin=oidc-failed. Never put provider messages in the URL.
        if (answer.status === 403) {
          const denied = (await answer.json()) as { error?: { code?: string } };
          if (denied?.error?.code === 'OIDC_PROVISIONING_DISABLED')
            return void res.redirect(303, FAILED + '&oidc_reason=provisioning');
        }
        return void res.redirect(303, FAILED);
      }
      const { token } = (await answer.json()) as { token: string };
      res.cookie(SIGNED_COOKIE, token, cookieOptions(req, 1)).redirect(303, DONE);
    } catch {
      res.redirect(303, FAILED);
    }
  });

  /** The page, back from the identity provider, picks up its sign-in. */
  router.post('/finish', async (req, res) => {
    const token = takeCookie(req, res, SIGNED_COOKIE);
    if (!token || !settings.accountApi)
      return send(res, failure(401, 'SIGNED_OUT', '企业账号登录已失效，请重新登录'));
    try {
      const me = await ask('GET', '/me', { authorization: `Bearer ${token}` });
      if (!me.ok) return send(res, failure(401, 'SIGNED_OUT', '企业账号登录已失效，请重新登录'));
      const profile = await me.json();
      if (!profile || typeof profile !== 'object' || Array.isArray(profile))
        return send(res, failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试'));
      res.json({ account: { ...profile, model_markup: settings.markup }, token });
    } catch {
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试'));
    }
  });
  return router;
}
