// Compose renders secrets into its JSON, including on some error paths. Never echo its output.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { readMarkup } from '../apps/server/src/markup.ts';
import { checkIntegrations } from './cloud-integrations.mts';

type Service = {
  environment?: Record<string, string>;
  ports?: { published: string; target: number }[];
  depends_on?: Record<string, { condition: string }>;
  volumes?: { type: string; target: string; source: string }[];
  network_mode?: string;
};

export function checkPlan(plan: { services: Record<string, Service> }) {
  const { app, api, db, caddy } = plan.services;
  if (!app || !api || !db || !caddy) throw new Error('缺少 app、api、db 或 caddy 服务');
  const domain = caddy.environment?.FRAMEOUT_DOMAIN ?? '';
  if (
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)
  )
    throw new Error('FRAMEOUT_DOMAIN 需要填写完整域名，不含协议、端口及路径');
  const token = app.environment?.FRAMEOUT_INTERNAL_TOKEN ?? '';
  const password = db.environment?.POSTGRES_PASSWORD ?? '';
  if (![token, password].every(value => /^[a-f0-9]{64}$/i.test(value)) || token === password)
    throw new Error(
      'FRAMEOUT_INTERNAL_TOKEN 和 FRAMEOUT_DB_PASSWORD 需分别用 openssl rand -hex 32 生成',
    );
  if (
    api.environment?.FRAMEOUT_PUBLIC_URL !== 'https://' + domain ||
    api.environment.FRAMEOUT_INTERNAL_TOKEN !== token ||
    app.environment?.FRAMEOUT_ACCOUNT_API_URL !== 'http://api:8001' ||
    api.environment.FRAMEOUT_DATABASE_URL !==
      'postgresql+psycopg://frameout:' + password + '@db:5432/frameout' ||
    db.environment?.POSTGRES_USER !== 'frameout' ||
    db.environment.POSTGRES_DB !== 'frameout'
  )
    throw new Error('请核对公开地址、内网账号地址、共享令牌与数据库连接');
  if (
    [app, api, db].some(item => item.ports?.length || item.network_mode === 'host') ||
    caddy.ports?.length !== 2 ||
    ![80, 443].every(port =>
      caddy.ports?.some(row => row.target === port && row.published === String(port)),
    )
  )
    throw new Error('请仅通过 Caddy 发布 80 和 443 端口');
  for (const [service, prerequisite] of [
    [caddy, 'app'],
    [app, 'api'],
    [api, 'db'],
  ] as const) {
    if (service.depends_on?.[prerequisite]?.condition !== 'service_healthy')
      throw new Error('请检查启动顺序和健康检查');
  }
  for (const [service, name, target] of [
    [db, 'db_data', '/var/lib/postgresql/data'],
    [api, 'media', '/data/media'],
    [app, 'app_data', '/data'],
    [caddy, 'caddy_data', '/data'],
  ] as const) {
    if (
      !service.volumes?.some(v => v.type === 'volume' && v.source === name && v.target === target)
    )
      throw new Error('请检查持久卷 ' + name);
  }
  readMarkup(app.environment.FRAMEOUT_MARKUP);
  checkIntegrations(app.environment, api.environment);
}

if (import.meta.main) {
  const file = path.resolve(process.argv[2] || 'deploy/.env');
  const result = spawnSync(
    'docker',
    ['compose', '--env-file', file, '-f', 'compose.yaml', 'config', '--format', 'json'],
    {
      cwd: path.resolve(import.meta.dirname, '..'),
      encoding: 'utf8',
      timeout: 20000,
    },
  );
  try {
    if (result.status !== 0) throw new Error('请检查 Docker Compose v2、配置文件路径及必填变量');
    checkPlan(JSON.parse(result.stdout));
    console.log('预检通过。仅检查了 Compose 配置，未启动服务或验证域名与证书。');
  } catch (error) {
    console.error(
      error instanceof Error && error.constructor === Error
        ? error.message
        : '无法读取 Compose 配置',
    );
    process.exitCode = 1;
  }
}
