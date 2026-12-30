import { expect, it } from 'vitest';
import { settingsFromEnv } from './config.ts';
import { checkPlan } from '../../../tools/check-cloud.mts';
import { catalogFromEnv } from './manifests.ts';

function plan() {
  const volume = (source: string, target: string) => ({ type: 'volume', source, target });
  const healthy = { condition: 'service_healthy' };
  const password = 'a'.repeat(64);
  const token = 'b'.repeat(64);
  const services = {
    db: {
      environment: {
        POSTGRES_DB: 'frameout',
        POSTGRES_USER: 'frameout',
        POSTGRES_PASSWORD: password,
      },
      volumes: [volume('db_data', '/var/lib/postgresql/data')],
      ports: [] as { published: string; target: number }[],
    },
    app: {
      environment: { FRAMEOUT_INTERNAL_TOKEN: token, FRAMEOUT_ACCOUNT_API_URL: 'http://api:8001' },
      depends_on: { api: healthy },
      volumes: [volume('app_data', '/data')],
    },
    api: {
      environment: {
        FRAMEOUT_INTERNAL_TOKEN: token,
        FRAMEOUT_PUBLIC_URL: 'https://studio.example.test',
        FRAMEOUT_DATABASE_URL: 'postgresql+psycopg://frameout:' + password + '@db:5432/frameout',
      },
      depends_on: { db: healthy },
      volumes: [volume('media', '/data/media')],
    },
    caddy: {
      environment: { FRAMEOUT_DOMAIN: 'studio.example.test' },
      depends_on: { app: healthy },
      ports: [80, 443].map(target => ({ target, published: String(target) })),
      volumes: [volume('caddy_data', '/data')],
    },
  };
  return { services };
}

it('validates the private cloud topology without including credentials in errors', () => {
  expect(() => checkPlan(plan())).not.toThrow();
  for (const change of [
    (p: ReturnType<typeof plan>) => p.services.db.ports.push({ target: 5432, published: '5432' }),
    (p: ReturnType<typeof plan>) => p.services.api.volumes.pop(),
    (p: ReturnType<typeof plan>) => (p.services.app.depends_on.api.condition = 'service_started'),
    (p: ReturnType<typeof plan>) =>
      (p.services.api.environment.FRAMEOUT_PUBLIC_URL = 'http://studio.example.test'),
    (p: ReturnType<typeof plan>) =>
      (p.services.caddy.environment.FRAMEOUT_DOMAIN = 'https://studio.example.test'),
    (p: ReturnType<typeof plan>) => (p.services.db.environment.POSTGRES_PASSWORD = 'b'.repeat(64)),
    (p: ReturnType<typeof plan>) =>
      (p.services.api.environment.FRAMEOUT_INTERNAL_TOKEN = 'c'.repeat(64)),
  ]) {
    const p = plan();
    change(p);
    expect(() => checkPlan(p)).toThrow(/^(?!.*[abc]{64}).+/);
  }
});

const oidc = {
  FRAMEOUT_OIDC_ISSUER: 'https://id.example.test/realms/film',
  FRAMEOUT_OIDC_CLIENT_ID: 'studio',
  FRAMEOUT_OIDC_CLIENT_SECRET: 'private-value',
};
const mail = {
  FRAMEOUT_SMTP_HOST: 'mail.example.test',
  FRAMEOUT_SMTP_FROM: 'studio@example.test',
};
const storage = {
  FRAMEOUT_S3_BUCKET: 'film',
  FRAMEOUT_S3_ENDPOINT: 'https://objects.example.test',
  FRAMEOUT_S3_REGION: 'local',
};

function configure(api = {}, app = {}) {
  const p = plan();
  Object.assign(p.services.api.environment, api);
  Object.assign(p.services.app.environment, app);
  return () => checkPlan(p);
}

it.each(['ark', 'dashscope', 'kling', 'minimax', 'vidu', 'openai', 'deepseek'] as const)(
  'checks the %s gateway like startup without printing the supplied address',
  provider => {
    const name = `FRAMEOUT_${provider.toUpperCase()}_BASE_URL`;
    for (const url of ['http://gateway.internal:8080/v1', 'https://gateway.example.test/v1']) {
      const env = { [name]: url + '/' };
      expect(configure({}, env)).not.toThrow();
      expect(catalogFromEnv(env).baseUrls[provider]).toBe(url);
    }
    for (const address of [
      'gateway.internal/private-value',
      'ftp://gateway.internal/private-value',
      'https://user:private-value@gateway.internal',
      'https://gateway.internal/v1?token=private-value',
      'https://gateway.internal/v1#private-value',
    ]) {
      const env = { [name]: address };
      for (const check of [configure({}, env), () => catalogFromEnv(env)]) {
        expect(check).toThrow(name);
        expect(check).not.toThrow(/gateway\.internal|private-value/);
      }
    }
  },
);

it('skips empty or unsupported gateways and never opens the container manifest path', () => {
  const env = {
    FRAMEOUT_ARK_BASE_URL: '',
    FRAMEOUT_FAL_BASE_URL: 'ignored',
    FRAMEOUT_IMAGINEART_BASE_URL: 'ignored',
  };
  expect(catalogFromEnv(env)).toEqual(catalogFromEnv({}));
  expect(configure({}, { ...env, FRAMEOUT_MANIFESTS_DIR: import.meta.filename })).not.toThrow();
});

it('allows all optional services off, instance roles, static keys and authenticated mail', () => {
  const disabled = { FRAMEOUT_S3_PREFIX: 'frameout/', FRAMEOUT_S3_PATH_STYLE: '1' };
  expect(
    configure({ ...disabled, FRAMEOUT_SMTP_TLS: 'starttls', FRAMEOUT_OIDC_ONLY: '0' }, disabled),
  ).not.toThrow();
  expect(
    configure(
      {
        ...storage,
        ...oidc,
        ...mail,
        FRAMEOUT_OIDC_ONLY: '1',
        FRAMEOUT_TOKEN_OPERATOR: 'x'.repeat(32),
      },
      storage,
    ),
  ).not.toThrow();
  const keys = {
    ...storage,
    FRAMEOUT_S3_ACCESS_KEY_ID: 'id',
    FRAMEOUT_S3_SECRET_ACCESS_KEY: 'private-value',
  };
  expect(
    configure(
      {
        ...keys,
        ...mail,
        FRAMEOUT_SMTP_USER: 'studio',
        FRAMEOUT_SMTP_PASSWORD: 'private-value',
        FRAMEOUT_SMTP_TLS: 'ssl',
      },
      {
        ...keys,
        FRAMEOUT_API_LIMITS: '{"*":{"daily":0}}',
        FRAMEOUT_API_TOKENS: 'studio:' + 'x'.repeat(24),
      },
    ),
  ).not.toThrow();
});

it('allows custom S3 regions and HTTPS hosts without requiring a public domain', () => {
  for (const [region, endpoint] of [
    ['us-east-1', ''],
    ['local', 'https://object-store:9000/tenant'],
    ['eu-test-1', 'https://objects.example.test./assets'],
    ['auto', 'https://192.0.2.1:9443'],
    ['x'.repeat(63), 'https://[2001:db8::1]:9443/assets'],
  ]) {
    const env = { ...storage, FRAMEOUT_S3_REGION: region, FRAMEOUT_S3_ENDPOINT: endpoint };
    expect(configure(env, env)).not.toThrow();
  }
});

it('treats only an empty S3 bucket as disabled', () => {
  const off = { FRAMEOUT_S3_BUCKET: '', FRAMEOUT_S3_REGION: '' };
  expect(configure(off, off)).not.toThrow();
  const blank = { ...off, FRAMEOUT_S3_BUCKET: '   ' };
  expect(configure(blank, blank)).toThrow('FRAMEOUT_S3_BUCKET');
  const spaced = { ...storage, FRAMEOUT_S3_BUCKET: 'private film' };
  expect(configure(spaced, spaced)).toThrow('FRAMEOUT_S3_BUCKET');
  expect(configure(spaced, spaced)).not.toThrow('private film');
});

it('rejects S3 regions refused at account service startup without echoing them', () => {
  for (const region of [
    'cn_hongkong',
    '1234',
    ' local ',
    '-eu',
    'eu-',
    'eu.west',
    'x'.repeat(64),
  ]) {
    const env = { ...storage, FRAMEOUT_S3_REGION: region };
    const check = configure(env, env);
    expect(check).toThrow('FRAMEOUT_S3_REGION');
    expect(check).not.toThrow(region);
  }
});

it('checks the raw S3 endpoint host before URL normalization without echoing its value', () => {
  for (const host of [
    'object_store:9000',
    'bad..example.test',
    '-bad.test',
    'bad-.test',
    '%73tore.example.test',
    'x'.repeat(64) + '.test',
    ('x'.repeat(63) + '.').repeat(4) + 'test',
  ]) {
    const env = { ...storage, FRAMEOUT_S3_ENDPOINT: `https://${host}/private-value` };
    const check = configure(env, env);
    expect(check).toThrow('FRAMEOUT_S3_ENDPOINT');
    expect(check).not.toThrow(host);
    expect(check).not.toThrow('private-value');
  }
});

it('identifies broken integrations without echoing any submitted values', () => {
  for (const [api, app, name] of [
    [{ FRAMEOUT_OIDC_ONLY: '1' }, {}, 'OIDC'],
    [{ FRAMEOUT_OIDC_DISABLE_PASSWORD: '1' }, {}, 'OIDC'],
    [{ ...oidc, FRAMEOUT_OIDC_DISABLE_PASSWORD: 'yes' }, {}, 'OIDC_DISABLE_PASSWORD'],
    [{ FRAMEOUT_OIDC_ONLY: 'true', ...oidc }, {}, 'OIDC_ONLY'],
    [{ ...oidc, FRAMEOUT_OIDC_ISSUER: 'https://private-value@id.example.test' }, {}, 'OIDC_ISSUER'],
    [{ FRAMEOUT_OIDC_CLIENT_SECRET: 'private-value' }, {}, 'OIDC'],
    [{ FRAMEOUT_TOKEN_OPERATOR: 'x'.repeat(32) }, {}, 'OIDC'],
    [{ ...oidc, FRAMEOUT_TOKEN_OPERATOR: 'b'.repeat(64) }, {}, 'TOKEN_OPERATOR'],
    [{ ...oidc, FRAMEOUT_TOKEN_OPERATOR: 'fo_pat_' + 'x'.repeat(32) }, {}, 'TOKEN_OPERATOR'],
    [{ FRAMEOUT_SMTP_PASSWORD: 'private-value' }, {}, 'SMTP'],
    [{ ...mail, FRAMEOUT_SMTP_USER: 'private-value' }, {}, 'SMTP'],
    [{ ...mail, FRAMEOUT_SMTP_TLS: 'local' }, {}, 'SMTP'],
    [{ ...mail, FRAMEOUT_SMTP_PORT: '65536' }, {}, 'SMTP'],
    [{ ...mail, FRAMEOUT_SMTP_FROM: 'private-value' }, {}, 'SMTP'],
    [storage, {}, 'S3'],
    [
      { FRAMEOUT_S3_BUCKET: 'film', FRAMEOUT_S3_REGION: '' },
      { FRAMEOUT_S3_BUCKET: 'film', FRAMEOUT_S3_REGION: '' },
      'S3_REGION',
    ],
    [
      { ...storage, FRAMEOUT_S3_ACCESS_KEY_ID: 'private-value' },
      { ...storage, FRAMEOUT_S3_ACCESS_KEY_ID: 'private-value' },
      'S3',
    ],
    [
      { FRAMEOUT_S3_ENDPOINT: 'https://private-value' },
      { FRAMEOUT_S3_ENDPOINT: 'https://private-value' },
      'S3',
    ],
    [
      { ...storage, FRAMEOUT_S3_ENDPOINT: 'http://private-value' },
      { ...storage, FRAMEOUT_S3_ENDPOINT: 'http://private-value' },
      'S3_ENDPOINT',
    ],
    [{}, { FRAMEOUT_API_TOKENS: 'private-value' }, 'API_TOKENS'],
    [{}, { FRAMEOUT_API_LIMITS: '{"private-value":{"daily":-1}}' }, 'API_LIMITS'],
  ] as const) {
    const check = configure(api, app);
    expect(check).toThrow('FRAMEOUT_' + name);
    expect(check).not.toThrow(/private-value|b{64}|x{32}/);
  }
});

it('checks team delivery policy even while new uploads are paused', () => {
  for (const [key, ceiling] of [
    ['FRAMEOUT_TEAM_CLIP_MAX_MIB', 100],
    ['FRAMEOUT_TEAM_CLIP_MAX_SECONDS', 900],
  ] as const) {
    for (const value of ['', ' 001 ', String(ceiling)])
      expect(configure({ [key]: value })).not.toThrow();
    for (const value of [
      '0',
      '-1',
      '+1',
      '2.1',
      '1e1',
      '２',
      String(ceiling + 1),
      'private-value',
    ]) {
      const check = configure({ FRAMEOUT_DISABLE_TEAM_DELIVERY: '1', [key]: value });
      expect(check).toThrow(key);
      expect(check).not.toThrow(/private-value/);
    }
  }
  for (const flag of ['', '0', '1'])
    expect(configure({ FRAMEOUT_DISABLE_TEAM_DELIVERY: flag })).not.toThrow();
  const check = configure({ FRAMEOUT_DISABLE_TEAM_DELIVERY: 'private-value' });
  expect(check).toThrow('FRAMEOUT_DISABLE_TEAM_DELIVERY');
  expect(check).not.toThrow(/private-value/);
});

it('checks the team size independently of mail delivery', () => {
  for (const value of ['', ' 001 ', '12', '50'])
    expect(configure({ FRAMEOUT_TEAM_MEMBER_LIMIT: value })).not.toThrow();
  for (const value of ['0', '-1', '+1', '1.2', '1e0', '51', '２', 'private-value']) {
    const check = configure({ ...mail, FRAMEOUT_TEAM_MEMBER_LIMIT: value });
    expect(check).toThrow('FRAMEOUT_TEAM_MEMBER_LIMIT');
    expect(check).not.toThrow(/private-value/);
  }
});

it('validates the account markup before deployment and at startup without disclosing values', () => {
  for (const [value, expected] of [
    [undefined, 1],
    ['', 1],
    ['  ', 1],
    ['1', 1],
    [' 1.5 ', 1.5],
    ['15e-1', 1.5],
  ] as const) {
    const env = { FRAMEOUT_MARKUP: value };
    expect(configure({}, env)).not.toThrow();
    expect(settingsFromEnv(env).markup).toBe(expected);
  }
  for (const value of ['0', '-1', '0.99', 'NaN', 'Infinity', '1e400', '0x10', 'private-value']) {
    const env = { FRAMEOUT_MARKUP: value };
    for (const check of [configure({}, env), () => settingsFromEnv(env)]) {
      expect(check).toThrow('FRAMEOUT_MARKUP');
      expect(check).not.toThrow('private-value');
    }
  }
});

it('limits email invitations to one through seven days even with SMTP off', () => {
  for (const value of ['', ' 001 ', '3', '7'])
    expect(configure({ ...mail, FRAMEOUT_INVITE_DAYS: value })).not.toThrow();
  for (const value of ['0', '-1', '+1', '1.2', '1e0', '8', '２', 'private-value']) {
    const check = configure({ FRAMEOUT_INVITE_DAYS: value });
    expect(check).toThrow('FRAMEOUT_INVITE_DAYS');
    expect(check).not.toThrow(/private-value/);
  }
});

it('accepts only blank or positive whole days up to the film link limit', () => {
  for (const value of ['', ' 001 ', '30', '36500'])
    expect(configure({ FRAMEOUT_FILM_SHARE_MAX_DAYS: value })).not.toThrow();
  for (const value of ['0', '+1', '1.2', '1e3', '36501', 'private-value']) {
    const check = configure({ FRAMEOUT_FILM_SHARE_MAX_DAYS: value });
    expect(check).toThrow('FRAMEOUT_FILM_SHARE_MAX_DAYS');
    expect(check).not.toThrow(/private-value/);
  }
});

it('accepts only blank or positive whole days up to the personal token limit', () => {
  for (const value of ['', ' 001 ', '30', '36500'])
    expect(configure({ FRAMEOUT_PAT_MAX_DAYS: value })).not.toThrow();
  for (const value of ['0', '+1', '1.2', '1e3', '36501', 'private-value']) {
    const check = configure({ FRAMEOUT_PAT_MAX_DAYS: value });
    expect(check).toThrow('FRAMEOUT_PAT_MAX_DAYS');
    expect(check).not.toThrow(/private-value/);
  }
});

it('accepts only 1 to 20 active personal tokens per user or a blank default', () => {
  for (const value of ['', ' ', ' 01 ', '8', '20'])
    expect(configure({ FRAMEOUT_PAT_MAX_PER_USER: value })).not.toThrow();
  for (const value of ['0', '-1', '+1', '1.1', '1e1', '21', '１', 'private-value']) {
    const check = configure({ FRAMEOUT_PAT_MAX_PER_USER: value });
    expect(check).toThrow('FRAMEOUT_PAT_MAX_PER_USER');
    expect(check).not.toThrow(/private-value/);
  }
});

it('checks the account session duration independently of enterprise sign-in', () => {
  for (const value of ['', ' 0480 ', '1', '43200'])
    expect(configure({ FRAMEOUT_SESSION_MINUTES: value })).not.toThrow();
  for (const value of ['0', '-1', '1.5', '+9', '1e2', '７', '43201', 'private-value']) {
    const check = configure({ FRAMEOUT_SESSION_MINUTES: value });
    expect(check).toThrow('FRAMEOUT_SESSION_MINUTES');
    expect(check).not.toThrow(/private-value/);
  }
});

it('validates the self-service token policy without requiring enterprise sign-in', () => {
  for (const value of ['', '0', '1'])
    expect(configure({ FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS: value })).not.toThrow();
  for (const value of ['true', '01', ' 1 ', 'private-value']) {
    const check = configure({ FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS: value });
    expect(check).toThrow('FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS');
    expect(check).not.toThrow(/private-value/);
  }
});

it('validates the film sharing switch even when object storage is not configured', () => {
  for (const value of ['', '0', '1'])
    expect(configure({ FRAMEOUT_DISABLE_FILM_SHARING: value })).not.toThrow();
  for (const value of ['true', '01', ' 1 ', 'private-value']) {
    const check = configure({ FRAMEOUT_DISABLE_FILM_SHARING: value });
    expect(check).toThrow('FRAMEOUT_DISABLE_FILM_SHARING');
    expect(check).not.toThrow(/private-value/);
  }
});
