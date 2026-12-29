// One stateless Streamable HTTP request from the FRAMEOUT server, after it has checked the
// caller's personal token. Never reuse a server, a transport or a tool closure across callers.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { AppError } from './app-client.ts';
import { registerEngineProjectTools } from './engine-project-tools.ts';
import { engineCall, registerEngineTools, type EngineApi } from './engine-tools.ts';

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});
const safely =
  <A>(run: (args: A) => Promise<ReturnType<typeof text>>) =>
  async (args: A) => {
    try {
      return await run(args);
    } catch (error) {
      // Do not return internal exceptions, paths or request details to a remote caller.
      const { code, message } =
        error instanceof AppError ? error : { code: 'ENGINE_ERROR', message: '帧外服务请求失败' };
      return { ...text({ error: { code, message } }), isError: true };
    }
  };

const INLINE_LIMIT = 8 * 1024 * 1024;
const PROJECT_LIMIT = 100 * 1024 * 1024;
const mime = z
  .string()
  .max(120)
  .regex(/^(image|video|audio)\/[\w.+-]+$/);
const data = z
  .string()
  .min(1)
  .max(Math.ceil(INLINE_LIMIT / 3) * 4)
  .base64();

function decode(base64: string) {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > INLINE_LIMIT) throw new AppError('TOO_LARGE', '内嵌文件最大 8 MiB');
  return bytes;
}

// Stop even a chunked response at the limit. Larger downloads stay on the authenticated API.
async function readBytes(response: Response, limit: number) {
  if (!response.body) throw new AppError('EMPTY_FILE', '结果文件为空');
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function registerRemoteFiles(server: McpServer, api: EngineApi) {
  const upload = async (route: string, mimeType: string, body: Buffer<ArrayBuffer>) =>
    text(
      await (
        await engineCall(api, route, {
          method: 'POST',
          headers: { 'content-type': mimeType },
          body,
        })
      ).json(),
    );

  server.registerTool(
    'engine_upload',
    {
      title: '上传素材到帧外服务',
      description:
        '上传最多 8 MiB 的图片、视频或音频，返回文件 id，供 engine_render 使用。base64 不带 data URL 前缀。',
      inputSchema: z.strictObject({ mimeType: mime, base64: data }),
    },
    safely(async ({ mimeType, base64 }) => upload('/files', mimeType, decode(base64))),
  );

  server.registerTool(
    'engine_download',
    {
      title: '下载帧外服务上的结果',
      description:
        '返回结果的 mimeType 和 base64。超过 8 MiB 时返回 downloadPath，用同一个人令牌在本站 GET 该路径。',
      inputSchema: z.strictObject({ id: z.string().regex(/^(api|render)_[\w-]{1,64}$/) }),
      annotations: { readOnlyHint: true },
    },
    safely(async ({ id }) => {
      const route = `/${id.startsWith('render_') ? 'renders' : 'tasks'}/${id}/result`;
      const response = await engineCall(api, route);
      const mimeType = response.headers.get('content-type')?.split(';')[0];
      const bytes = await readBytes(response, INLINE_LIMIT);
      return text(
        bytes
          ? { mimeType, base64: bytes.toString('base64') }
          : { mimeType, downloadPath: '/api/v1' + route },
      );
    }),
  );

  server.registerTool(
    'engine_import_media',
    {
      title: '把素材放到服务器上的项目里',
      description:
        '把成功的生成任务（taskId）或最多 8 MiB 的文件（mimeType 和 base64）放进项目，返回 cardId 和新的 version。',
      inputSchema: z.strictObject({
        projectId: z.string().regex(/^[a-z0-9]{1,40}$/),
        taskId: z
          .string()
          .regex(/^api_[\w-]{1,64}$/)
          .optional(),
        mimeType: mime.optional(),
        base64: data.optional(),
        name: z.string().optional(),
      }),
    },
    safely(async ({ projectId, taskId, mimeType, base64, name }) => {
      const route = `/projects/${projectId}/media?name=${encodeURIComponent(name ?? taskId ?? '素材')}`;
      if (taskId && !mimeType && !base64) {
        const result = await engineCall(api, `/tasks/${taskId}/result`);
        const type = mime.safeParse(result.headers.get('content-type')?.split(';')[0]);
        if (!type.success) {
          await result.body?.cancel();
          throw new AppError('UNSUPPORTED', '任务结果不是图片、视频或音频');
        }
        const bytes = await readBytes(result, PROJECT_LIMIT);
        if (!bytes) throw new AppError('TOO_LARGE', '项目素材最大 100 MiB');
        return upload(route, type.data, bytes);
      }
      if (!taskId && mimeType && base64) return upload(route, mimeType, decode(base64));
      throw new AppError('INVALID_ARGS', '请提供 taskId 或一组 mimeType 和 base64，二选一');
    }),
  );
}

export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  api: EngineApi,
) {
  const server = new McpServer({ name: 'frameout', version: '0.1.0' });
  registerEngineTools(server, safely, api);
  registerEngineProjectTools(server, safely, api);
  registerRemoteFiles(server, api);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.once('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
