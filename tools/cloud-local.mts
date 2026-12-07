// 本机假云端：在这台电脑上跑一套帧外云端（账号后端 FastAPI + 云端模式的服务），用来把
// 「没带 Key 的用户用帧外账号付费」整条路走通，不需要服务器。
//
//   FRAMEOUT_PLATFORM_ARK_KEY=… pnpm cloud:local
//
// 然后另开终端，让本机服务把帧外账号的请求转到这里：
//   FRAMEOUT_CLOUD_URL=http://127.0.0.1:8100 pnpm dev:server   （网页版，再 pnpm dev:web）
//   FRAMEOUT_CLOUD_URL=http://127.0.0.1:8100 pnpm desktop       （桌面版）
// 给测试账号充值：pnpm cloud:top-up 邮箱 元
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const data = path.join(root, '.cloud-local');
mkdirSync(data, { recursive: true });
const token = randomBytes(24).toString('hex');
const API_PORT = 8101;
const CLOUD_PORT = 8100;

// Whichever FRAMEOUT_PLATFORM_<PROVIDER>_KEY are set, by provider name.
const keys = Object.keys(process.env)
  .filter(name => /^FRAMEOUT_PLATFORM_\w+_KEY$/.test(name) && process.env[name])
  .map(name => name.slice('FRAMEOUT_PLATFORM_'.length, -'_KEY'.length));
if (!keys.length)
  console.warn('没有设置帧外自己的 Key（FRAMEOUT_PLATFORM_ARK_KEY 等），付费调用会提示暂不支持。');

const run = (name: string, command: string, args: string[], cwd: string, env: object) => {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.on('exit', code => {
    console.error(`${name} 退出了（${code}），假云端停止。`);
    process.exit(1);
  });
  return child;
};

const api = run(
  '账号后端',
  'uv',
  ['run', 'uvicorn', 'frameout_api.main:create_app', '--factory', '--port', String(API_PORT)],
  path.join(root, 'apps/api'),
  {
    FRAMEOUT_DATABASE_URL: `sqlite:///${path.join(data, 'frameout.db')}`,
    FRAMEOUT_INTERNAL_TOKEN: token,
    FRAMEOUT_MEDIA_DIR: path.join(data, 'team-media'),
  },
);
const cloud = run('云端服务', 'node', ['src/index.ts'], path.join(root, 'apps/server'), {
  PORT: String(CLOUD_PORT),
  FRAMEOUT_ACCOUNT_API_URL: `http://127.0.0.1:${API_PORT}`,
  FRAMEOUT_INTERNAL_TOKEN: token,
});
console.log(
  `假云端：http://127.0.0.1:${CLOUD_PORT}（账号后端 ${API_PORT}），帧外 Key：${keys.join('、') || '无'}`,
);
const stop = () => {
  api.kill();
  cloud.kill();
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
