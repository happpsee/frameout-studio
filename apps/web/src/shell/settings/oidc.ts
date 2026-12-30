export const ACCOUNT_PATH = '/api/account';

export interface OidcConfig {
  enabled: boolean;
  name: string;
  /** Email/password registration is closed, even on sites without company sign-in. */
  only: boolean;
  /** Existing accounts also need the company provider for new sign-ins. */
  password_disabled?: boolean;
  /** Company sign-in can link an existing user, but will not make a new account. */
  provisioning_disabled?: boolean;
  web_sign_in_url?: string;
}
let oidcConfigLoad: Promise<OidcConfig> | null = null;
/** The site's sign-in and registration options, fetched once per page. */
export function oidcConfig(): Promise<OidcConfig> {
  const off: OidcConfig = { enabled: false, name: '', only: false };
  oidcConfigLoad ??= fetch(ACCOUNT_PATH + '/oidc/config', {
    credentials: 'omit',
    signal: AbortSignal.timeout(10_000),
  })
    .then(async response => {
      if (response.status === 404) return off; // Legacy server without the OIDC route.
      if (!response.ok) throw new Error('Sign-in settings unavailable');
      const config = (await response.json()) as OidcConfig;
      if (typeof config?.enabled !== 'boolean') throw new Error('Invalid sign-in settings');
      return config;
    })
    .catch((error: unknown) => {
      oidcConfigLoad = null;
      throw error;
    });
  return oidcConfigLoad;
}
export const startOidc = () => window.location.assign(ACCOUNT_PATH + '/oidc/start');
