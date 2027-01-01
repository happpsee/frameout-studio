// Only report variable names. Even malformed input can contain credentials.
import { isIPv6 } from 'node:net';
import {
  readApiFileLimit,
  readApiLimits,
  readApiMaxActive,
  readApiTokens,
} from '../apps/server/src/engine-config.ts';
import { gatewayCatalog } from '../packages/shared/src/manifest/catalog.ts';

type Env = Record<string, string | undefined>;

function httpsUrl(value: string) {
  return /^https:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(value) && URL.canParse(value);
}

function checkIdentity(api: Env) {
  const issuer = api.FRAMEOUT_OIDC_ISSUER;
  const client = api.FRAMEOUT_OIDC_CLIENT_ID;
  const secret = api.FRAMEOUT_OIDC_CLIENT_SECRET;
  const flags = [
    'FRAMEOUT_OIDC_ONLY',
    'FRAMEOUT_OIDC_DISABLE_PASSWORD',
    'FRAMEOUT_OIDC_DISABLE_PROVISIONING',
  ];
  for (const flag of flags) {
    if (!['0', '1'].includes(api[flag] || '0')) throw new Error(flag + ' 只能留空或填 0、1');
  }
  const restricted = flags.some(flag => api[flag] === '1');
  const operator = api.FRAMEOUT_TOKEN_OPERATOR;
  if (!issuer && !client && !secret && !api.FRAMEOUT_OIDC_NAME && !restricted && !operator) return;
  if (!issuer || !client?.trim() || !secret?.trim())
    throw new Error(
      '启用企业登录或企业代发时需同时设置 FRAMEOUT_OIDC_ISSUER、FRAMEOUT_OIDC_CLIENT_ID 和 FRAMEOUT_OIDC_CLIENT_SECRET',
    );
  if (api.FRAMEOUT_OIDC_DISABLE_PROVISIONING === '1' && !api.FRAMEOUT_PUBLIC_URL?.trim())
    throw new Error('暂停企业自动开户时需配置 FRAMEOUT_PUBLIC_URL');
  if (!httpsUrl(issuer))
    throw new Error('FRAMEOUT_OIDC_ISSUER 需为 HTTPS 地址，不含用户信息、查询参数及片段');
  if (
    operator &&
    (!/^[!-~]{32,}$/.test(operator) ||
      operator.startsWith('fo_pat_') ||
      operator === api.FRAMEOUT_INTERNAL_TOKEN)
  )
    throw new Error('FRAMEOUT_TOKEN_OPERATOR 需为独立的运维令牌，请用 openssl rand -hex 32 生成');
}

// smtplib receives the host and port separately. Keep this in sync with invite_mail.py.
function smtpHost(host: string) {
  if (/[\s/@\\?#[\]]/.test(host)) return false;
  if (!host.includes(':')) return !host.includes('%');
  const [address, zone, extra] = host.split('%');
  return (
    isIPv6(address) && extra === undefined && (zone === undefined || /^[a-z0-9_.-]+$/i.test(zone))
  );
}

// Match the API's InviteDomains parser, including internal domains and surrounding spaces.
function checkInviteDomains(value = '') {
  const trim = (part: string) => part.replace(/^[ \t]+|[ \t]+$/g, '');
  if (!trim(value)) return;
  for (const item of value.split(',')) {
    const domain = trim(item);
    const labels = domain.split('.');
    if (
      domain.length > 253 ||
      labels.length < 2 ||
      !labels.every(label => hostLabel.test(label)) ||
      /^\d+$/.test(labels[labels.length - 1])
    )
      throw new Error(
        'FRAMEOUT_TEAM_INVITE_DOMAINS 请用英文逗号分隔完整邮箱域名，如 studio.example,partner.example，不支持通配符',
      );
  }
}

function checkInvites(api: Env) {
  checkInviteDomains(api.FRAMEOUT_TEAM_INVITE_DOMAINS);
  const members = api.FRAMEOUT_TEAM_MEMBER_LIMIT?.trim();
  if (members && (!/^\d+$/.test(members) || Number(members) < 1 || Number(members) > 50))
    throw new Error('FRAMEOUT_TEAM_MEMBER_LIMIT 必须是 1 到 50 的整数或留空');
  const days = api.FRAMEOUT_INVITE_DAYS?.trim();
  if (days && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > 7))
    throw new Error('FRAMEOUT_INVITE_DAYS 必须是 1 到 7 的整数或留空');
  const host = api.FRAMEOUT_SMTP_HOST;
  const sender = api.FRAMEOUT_SMTP_FROM;
  const user = api.FRAMEOUT_SMTP_USER;
  const password = api.FRAMEOUT_SMTP_PASSWORD;
  const tls = api.FRAMEOUT_SMTP_TLS ?? 'starttls';
  const port = api.FRAMEOUT_SMTP_PORT?.trim();
  if (!host && !sender && !user && !password && !port && tls === 'starttls') return;
  if (!host || !smtpHost(host))
    throw new Error(
      'FRAMEOUT_SMTP_HOST 只填主机名或不带方括号的 IP，端口请填入 FRAMEOUT_SMTP_PORT',
    );
  if (!sender || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/.test(sender))
    throw new Error('FRAMEOUT_SMTP_FROM 需为发件邮箱地址');
  if (Boolean(user) !== Boolean(password))
    throw new Error('请同时填写 FRAMEOUT_SMTP_USER 和 FRAMEOUT_SMTP_PASSWORD 或全部留空');
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))
    throw new Error('FRAMEOUT_SMTP_PORT 必须是 1 到 65535 的整数或留空');
  const local = tls === 'local' && ['localhost', '127.0.0.1'].includes(host) && !user;
  if (!local && tls !== 'ssl' && tls !== 'starttls')
    throw new Error('FRAMEOUT_SMTP_TLS 需为 starttls 或 ssl，local 仅供免认证的本机回环测试');
}

const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function storageEndpoint(value: string) {
  if (!httpsUrl(value)) return false;
  // The API's S3 client checks the original host, before URL decoding or conversion to ASCII.
  const authority = value.slice('https://'.length).split('/', 1)[0];
  if (authority.startsWith('[')) return true; // URL.canParse already checked the IPv6 literal.
  const host = authority.split(':', 1)[0];
  return (
    host.length <= 255 &&
    host
      .replace(/\.$/, '')
      .split('.')
      .every(label => hostLabel.test(label))
  );
}

function checkStorage(app: Env, api: Env) {
  for (const field of [
    'BUCKET',
    'ENDPOINT',
    'REGION',
    'PREFIX',
    'PATH_STYLE',
    'ACCESS_KEY_ID',
    'SECRET_ACCESS_KEY',
  ]) {
    const key = 'FRAMEOUT_S3_' + field;
    if ((app[key] || '') !== (api[key] || ''))
      throw new Error('app 与 api 的 ' + key + ' 配置不一致');
  }
  const endpoint = app.FRAMEOUT_S3_ENDPOINT;
  const id = app.FRAMEOUT_S3_ACCESS_KEY_ID;
  const secret = app.FRAMEOUT_S3_SECRET_ACCESS_KEY;
  const bucket = app.FRAMEOUT_S3_BUCKET;
  if (!bucket) {
    if (id || secret || endpoint || app.FRAMEOUT_S3_REGION)
      throw new Error('启用对象存储需填写 FRAMEOUT_S3_BUCKET');
    return;
  }
  if (/\s/.test(bucket)) throw new Error('FRAMEOUT_S3_BUCKET 不能含空白字符');
  const region = app.FRAMEOUT_S3_REGION;
  if (!region) throw new Error('启用对象存储需填写 FRAMEOUT_S3_REGION');
  if (!hostLabel.test(region) || /^\d+$/.test(region))
    throw new Error(
      'FRAMEOUT_S3_REGION 需为 1 至 63 个英文字母、数字或连字符，不能全为数字，首尾不能是连字符',
    );
  if (Boolean(id) !== Boolean(secret))
    throw new Error(
      '请同时填写 FRAMEOUT_S3_ACCESS_KEY_ID 和 FRAMEOUT_S3_SECRET_ACCESS_KEY，或全部留空使用实例角色',
    );
  if (endpoint && !storageEndpoint(endpoint))
    throw new Error(
      'FRAMEOUT_S3_ENDPOINT 需为主机名或 IP 有效的 HTTPS 地址，不含用户信息、查询参数及片段',
    );
  if (!['0', '1'].includes(app.FRAMEOUT_S3_PATH_STYLE || '1'))
    throw new Error('FRAMEOUT_S3_PATH_STYLE 只能填 0 或 1');
}

function checkUploads(api: Env) {
  if (!['', '0', '1'].includes(api.FRAMEOUT_DISABLE_TEAM_DELIVERY ?? ''))
    throw new Error('FRAMEOUT_DISABLE_TEAM_DELIVERY 只能留空或填 0、1');
  for (const [key, maximum] of [
    ['FRAMEOUT_TEAM_CLIP_MAX_MIB', 100],
    ['FRAMEOUT_TEAM_CLIP_MAX_SECONDS', 900],
    ['FRAMEOUT_FILM_SHARE_MAX_MIB', 250],
  ] as const) {
    const value = api[key]?.trim();
    if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > maximum))
      throw new Error(`${key} 必须是 1 到 ${maximum} 的整数或留空`);
  }
}

export function checkIntegrations(app: Env = {}, api: Env = {}) {
  const minutes = api.FRAMEOUT_SESSION_MINUTES?.trim();
  if (minutes && (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 43_200))
    throw new Error('FRAMEOUT_SESSION_MINUTES 必须是 1 到 43200 的整数或留空');
  if (!['', '0', '1'].includes(api.FRAMEOUT_DISABLE_REGISTRATION ?? ''))
    throw new Error('FRAMEOUT_DISABLE_REGISTRATION 只能留空或填 0、1');
  if (!['', '0', '1'].includes(api.FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS ?? ''))
    throw new Error('FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS 只能留空或填 0、1');
  if (!['', '0', '1'].includes(api.FRAMEOUT_DISABLE_FILM_SHARING ?? ''))
    throw new Error('FRAMEOUT_DISABLE_FILM_SHARING 只能留空或填 0、1');
  const shareDays = api.FRAMEOUT_FILM_SHARE_MAX_DAYS?.trim();
  if (
    shareDays &&
    (!/^\d+$/.test(shareDays) || Number(shareDays) < 1 || Number(shareDays) > 36_500)
  )
    throw new Error('FRAMEOUT_FILM_SHARE_MAX_DAYS 必须是 1 到 36500 的整数或留空');
  const days = api.FRAMEOUT_PAT_MAX_DAYS?.trim();
  if (days && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > 36_500))
    throw new Error('FRAMEOUT_PAT_MAX_DAYS 必须是 1 到 36500 的整数或留空');
  const tokens = api.FRAMEOUT_PAT_MAX_PER_USER?.trim();
  if (tokens && (!/^\d+$/.test(tokens) || Number(tokens) < 1 || Number(tokens) > 20))
    throw new Error('FRAMEOUT_PAT_MAX_PER_USER 必须是 1 到 20 的整数或留空');
  const creations = api.FRAMEOUT_TEAM_CREATION_LIMIT?.trim();
  if (creations && (!/^\d+$/.test(creations) || !Number.isSafeInteger(Number(creations))))
    throw new Error('FRAMEOUT_TEAM_CREATION_LIMIT 必须是 0 到 9007199254740991 的整数或留空');
  checkIdentity(api);
  checkUploads(api);
  checkInvites(api);
  checkStorage(app, api);
  gatewayCatalog(app);
  readApiLimits(app.FRAMEOUT_API_LIMITS);
  readApiMaxActive(app.FRAMEOUT_API_MAX_ACTIVE);
  readApiFileLimit(app.FRAMEOUT_API_FILE_LIMIT_MB);
  readApiTokens(app.FRAMEOUT_API_TOKENS);
}
