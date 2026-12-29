import { expect, it } from 'vitest';
import { checkPlan } from '../../../tools/check-cloud.mts';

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
