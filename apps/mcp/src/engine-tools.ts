// Tools for a FRAMEOUT server's engine API (/api/v1), used when FRAMEOUT_API_URL and
// FRAMEOUT_API_TOKEN are set: generate, upload, render and download with no app open.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AppError } from './app-client.ts';

type Reply = { content: { type: 'text'; text: string }[] };
type Safely = <A>(run: (args: A) => Promise<Reply>) => (args: A) => Promise<Reply>;
const text = (value: unknown): Reply => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

export interface EngineApi {
  url: string;
  token: string;
}

export function engineApiFromEnv(env: NodeJS.ProcessEnv = process.env): EngineApi | null {
  const url = env.FRAMEOUT_API_URL?.replace(/\/+$/, '');
  return url && env.FRAMEOUT_API_TOKEN
    ? { url: `${url}/api/v1`, token: env.FRAMEOUT_API_TOKEN }
    : null;
}

export async function engineCall(api: EngineApi, route: string, init: RequestInit = {}) {
  const response = await fetch(api.url + route, {
    ...init,
    headers: { authorization: `Bearer ${api.token}`, ...init.headers },
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (response.ok) return response;
  const reply = (await response.json().catch(() => null)) as {
    error?: { code: string; message: string };
  } | null;
  throw new AppError(
    reply?.error?.code ?? 'ENGINE_ERROR',
    reply?.error?.message ?? `帧外服务返回 ${response.status}`,
  );
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const read = async (response: Response) => (await response.json()) as unknown;

export function registerEngineTools(
  server: McpServer,
  safely: Safely,
  api: EngineApi,
  mediaType?: (file: string) => string | undefined,
) {
  server.registerTool(
    'engine_generate',
    {
      title: '在帧外服务上生成',
      description:
        '在配置好的帧外服务上生成一张图片或一段视频，可能产生费用，请先征得同意。立即返回任务；用 engine_status 查，成功后用 engine_download 取文件。图片要 size（如 2K）；视频要 ratio、resolution、duration，可选首帧 reference（data URL 或公网 HTTPS）。',
      inputSchema: {
        kind: z.enum(['image', 'video']),
        provider: z
          .string()
          .describe('服务商：ark、dashscope、kling、minimax、vidu 等，取决于服务配置了哪些 Key'),
        model: z.string(),
        prompt: z.string(),
        size: z.string().optional(),
        ratio: z.string().optional(),
        resolution: z.string().optional(),
        duration: z.number().optional(),
        reference: z.string().optional(),
      },
    },
    safely(async ({ kind, ...body }) =>
      text(await read(await engineCall(api, kind === 'image' ? '/images' : '/videos', json(body)))),
    ),
  );

  server.registerTool(
    'engine_render',
    {
      title: '在帧外服务上渲染成片',
      description:
        '把生成任务的结果和上传的素材按顺序拼成 MP4。spec 的写法见服务的 /api/v1/openapi.json 里的 RenderRequest：clips [{ source: {task}|{file}, start?, end?, duration?, fadeIn?, fadeOut?, volume? }]，可选 music、subtitles、width、height。',
      inputSchema: { spec: z.record(z.string(), z.unknown()) },
    },
    safely(async ({ spec }) => text(await read(await engineCall(api, '/renders', json(spec))))),
  );

  server.registerTool(
    'engine_status',
    {
      title: '查帧外服务上的任务或渲染',
      description: '按 id 查生成任务（api_ 开头）或渲染（render_ 开头）的状态。',
      inputSchema: { id: z.string().regex(/^[\w-]{1,64}$/) },
      annotations: { readOnlyHint: true },
    },
    safely(async ({ id }) =>
      text(
        await read(
          await engineCall(
            api,
            `${id.startsWith('render_') ? '/renders' : '/tasks'}/${encodeURIComponent(id)}`,
          ),
        ),
      ),
    ),
  );

  // Only the local plugin may read or write a path on the host.
  if (!mediaType) return;
  server.registerTool(
    'engine_upload',
    {
      title: '上传素材到帧外服务',
      description:
        '把本机的图片、视频或音频传到帧外服务，返回文件 id，供 engine_render 的 {"file": id} 使用。',
      inputSchema: { path: z.string().describe('本机文件的绝对路径') },
    },
    safely(async ({ path: file }) => {
      const type = mediaType(file);
      if (!type) throw new AppError('UNSUPPORTED', '只支持图片、视频、音频文件');
      const body = new Uint8Array(await fs.readFile(file));
      return text(
        await read(
          await engineCall(api, '/files', {
            method: 'POST',
            headers: { 'content-type': type },
            body,
          }),
        ),
      );
    }),
  );

  server.registerTool(
    'engine_download',
    {
      title: '下载帧外服务上的结果',
      description: '把成功的生成任务或渲染的结果文件写到本机路径。',
      inputSchema: { id: z.string(), path: z.string().describe('写到本机的绝对路径') },
    },
    safely(async ({ id, path: file }) => {
      const route = `${id.startsWith('render_') ? '/renders' : '/tasks'}/${encodeURIComponent(id)}/result`;
      const bytes = new Uint8Array(await (await engineCall(api, route)).arrayBuffer());
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes);
      return text({ path: file, bytes: bytes.length });
    }),
  );
}
