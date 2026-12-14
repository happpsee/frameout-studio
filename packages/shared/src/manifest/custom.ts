// Checks a video service's manifest written by whoever runs the server, before anything is sent
// with it: the same shape as the built-in ones, plus where the service is (baseUrl), how its key
// is sent (authScheme) and which model to ask for (defaultModel). Errors say what to fix.
import { KLING_JWT_SCHEME } from './auth.ts';
import { manifestRequestUrl, operatorUrl } from './catalog.ts';
import { OPERATOR_NAMES, type Json } from './expression.ts';
import {
  createCall,
  pollPath,
  readTask,
  routeOf,
  type CustomVideoManifest,
  type TaskStatus,
} from './manifest.ts';

export class ManifestError extends Error {}

const FIELDS = [
  'id',
  'label',
  'baseUrl',
  'authScheme',
  'defaultModel',
  'durations',
  'resolutions',
  'routes',
  'create',
  'poll',
  'response',
  'statuses',
  'billing',
];
const STATUSES: readonly TaskStatus[] = ['queued', 'running', 'succeeded', 'failed'];
const SAMPLE = {
  model: 'model',
  prompt: '测试',
  duration: 5,
  resolution: '720p',
  ratio: '16:9',
  firstFrame: 'https://example.com/first.png',
  images: [],
  audios: [],
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function fail(detail: string): never {
  throw new ManifestError(`视频服务清单有误：${detail}`);
}

function text(value: unknown, field: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    fail(`缺少 ${field}，或它不是 200 字以内的文字`);
  if (pattern && !pattern.test(value)) fail(`${field} 的写法不对`);
  return value.trim();
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!isObject(value)) fail(`${field} 必须是一个对象`);
  return value;
}

/** Every `{"$op": ...}` in the manifest must be one the expression language knows. */
function knownOperators(value: unknown, field: string) {
  if (Array.isArray(value)) return value.forEach(item => knownOperators(item, field));
  if (!isObject(value)) return;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0].startsWith('$') && !OPERATOR_NAMES.has(keys[0]))
    fail(`${field} 里有不认识的写法 ${keys[0]}`);
  for (const key of keys) knownOperators(value[key], field);
}

function pattern(value: unknown, field: string, groups: number): string {
  const source = text(value, field);
  let regex: RegExp;
  try {
    regex = new RegExp(`${source}|`);
  } catch {
    fail(`${field} 不是有效的正则表达式`);
  }
  if (regex.exec('')!.length - 1 !== groups)
    fail(`${field} 需要恰好 ${groups} 个括号分组${groups ? '（任务 ID）' : ''}`);
  return source;
}

function options<T>(value: unknown, field: string, valid: (option: unknown) => option is T) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 30 || !value.every(valid))
    fail(`${field} 必须是包含 1 至 30 个有效选项的数组`);
  if (new Set(value).size !== value.length) fail(`${field} 不能包含重复选项`);
  return value;
}

function shape(value: unknown): CustomVideoManifest {
  const manifest = object(value, '清单');
  const unknown = Object.keys(manifest).filter(key => !FIELDS.includes(key));
  if (unknown.length) fail(`不认识的字段 ${unknown.join('、')}`);
  const baseUrl = operatorUrl(manifest.baseUrl);
  if (!baseUrl) fail('baseUrl 必须是完整的 http(s) 地址，不能带账号、查询参数或 #');
  const authScheme = text(manifest.authScheme, 'authScheme', /^[A-Za-z][\w-]{0,31}$/);
  if (authScheme === KLING_JWT_SCHEME && !baseUrl.startsWith('https:'))
    fail('KlingJWT 鉴权需要 HTTPS 地址');
  const durations = options(
    manifest.durations,
    'durations',
    (value): value is number =>
      typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30,
  );
  const resolutions = options(
    manifest.resolutions,
    'resolutions',
    (value): value is string =>
      typeof value === 'string' && /^(?:[1-9]\d{2,3}p|[48]k)$/.test(value),
  );
  const routes = object(manifest.routes, 'routes');
  const create = object(manifest.create, 'create');
  if (create.path === undefined || !isObject(create.body)) fail('create 需要 path 和对象 body');
  const poll = object(manifest.poll, 'poll');
  if (!text(poll.path, 'poll.path').includes('{{taskId}}')) fail('poll.path 里要有 {{taskId}}');
  const response = object(manifest.response, 'response');
  for (const field of ['taskId', 'status', 'video'])
    if (response[field] === undefined) fail(`response 缺少 ${field}`);
  const statuses = object(manifest.statuses, 'statuses');
  const words = Object.entries(statuses);
  if (!words.length || words.some(([, status]) => !STATUSES.includes(status as TaskStatus)))
    fail(`statuses 的每个状态都要对应 ${STATUSES.join('、')} 之一`);
  for (const field of ['create', 'response']) knownOperators(manifest[field], field);
  return {
    id: text(manifest.id, 'id', /^[a-z0-9][a-z0-9-]{0,39}$/),
    label: text(manifest.label, 'label'),
    baseUrl,
    authScheme,
    defaultModel: text(manifest.defaultModel, 'defaultModel'),
    ...(durations && { durations }),
    ...(resolutions && { resolutions }),
    routes: {
      create: pattern(routes.create, 'routes.create', 0),
      poll: pattern(routes.poll, 'routes.poll', 1),
    },
    create: { path: create.path as Json, body: create.body as Json },
    poll: { path: poll.path as string },
    response: response as CustomVideoManifest['response'],
    statuses: statuses as Record<string, TaskStatus>,
  };
}

/** The manifest, checked; throws a ManifestError that says what is wrong. */
export function parseVideoManifest(value: unknown): CustomVideoManifest {
  const manifest = shape(value);
  // Tried once on a made-up request, so a manifest that cannot work is refused now, not mid-task.
  let path: string;
  try {
    path = createCall(manifest, {
      ...SAMPLE,
      model: manifest.defaultModel,
      duration: manifest.durations?.[0] ?? SAMPLE.duration,
      resolution: manifest.resolutions?.[0] ?? SAMPLE.resolution,
    }).path;
    readTask(manifest, {});
  } catch (error) {
    fail(`表达式算不出来：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!manifestRequestUrl(manifest.baseUrl, path) || routeOf(manifest, 'POST', path) !== 'create')
    fail('create.path 必须位于 baseUrl 下并符合 routes.create');
  const poll = pollPath(manifest, 'task-1');
  if (!manifestRequestUrl(manifest.baseUrl, poll) || routeOf(manifest, 'GET', poll) !== 'poll')
    fail('poll.path 必须位于 baseUrl 下并符合 routes.poll');
  return manifest;
}
