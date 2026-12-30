/** Attached to an account call only. The server checks both membership and the signed-in user. */
export interface TeamBilling {
  team_id: string;
  user_id: number;
  project_id: string;
  project_title: string;
}

export function isTeamBilling(raw: unknown): raw is TeamBilling {
  const value = raw as Partial<TeamBilling> | null;
  return (
    typeof value?.team_id === 'string' &&
    /^[\w-]{1,16}$/.test(value.team_id) &&
    typeof value.user_id === 'number' &&
    Number.isSafeInteger(value.user_id) &&
    value.user_id > 0 &&
    typeof value.project_id === 'string' &&
    /^[\w-]{1,64}$/.test(value.project_id) &&
    typeof value.project_title === 'string' &&
    !!value.project_title.trim() &&
    value.project_title.length <= 120 &&
    Object.keys(value).length === 4
  );
}

/** Request body of `POST /api/ai`. */
export interface RelayEnvelope {
  provider: string;
  baseUrl: string;
  /** The user's own key; absent for a call paid from a 帧外账号. */
  apiKey?: string;
  /** Paid from the 帧外账号 whose sign-in goes in the Authorization header. */
  account?: true;
  /** Account quote at submission. Only the billing service receives this field. */
  quotedMarkup?: number;
  teamBilling?: TeamBilling;
  path: string;
  method: 'GET' | 'POST';
  body?: unknown;
}

/**
 * A 帧外账号 sign-in carried where a key would go, so code that asks "is there a key?" works for
 * both. createClient sends it as the account's Authorization, never as a provider key.
 */
export const ACCOUNT_KEY_PREFIX = 'frameout-account:';
export const isAccountKey = (key: string | undefined) =>
  Boolean(key?.startsWith(ACCOUNT_KEY_PREFIX));

/** Error body every non-2xx `/api` response uses. */
export interface ApiErrorBody {
  /** upstreamCode: the provider's own error code, passed through by the relay when it has one. */
  error: { code: string; message: string; upstreamCode?: string };
}

export const RELAY_PATH = '/api/ai';

/** GET: the operator's gateways and video services (a Catalog). */
export const PROVIDERS_PATH = '/api/providers';
