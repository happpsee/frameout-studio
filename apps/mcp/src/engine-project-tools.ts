// Canvas projects on a FRAMEOUT server, for a personal token (fo_pat_…): read and edit the
// projects a person keeps there, and put generated or local media on the canvas, no app open.
// The person sees the changes when they next open the project in the page.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AppError } from './app-client.ts';
import { engineCall, type EngineApi } from './engine-tools.ts';
import { OPERATIONS } from './project-tools.ts';

type Reply = { content: { type: 'text'; text: string }[] };
type Safely = <A>(run: (args: A) => Promise<Reply>) => (args: A) => Promise<Reply>;
const text = (value: unknown): Reply => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});
const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const id = (value: string) => encodeURIComponent(value);

export const isPersonalToken = (api: EngineApi) => api.token.startsWith('fo_pat_');

export function registerEngineProjectTools(
  server: McpServer,
  safely: Safely,
  api: EngineApi,
  mediaType?: (file: string) => string | undefined,
) {
  const call = async (route: string, init?: RequestInit) =>
    (await (await engineCall(api, route, init)).json()) as unknown;

  server.registerTool(
    'engine_list_projects',
    {
      title: '列出服务器上的项目',
      description: '列出你存在帧外服务器上的画布项目（id、标题、卡片数、镜头数、时长）。',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    safely(async () => text(await call('/projects'))),
  );

  server.registerTool(
    'engine_create_project',
    {
      title: '在服务器上新建项目',
      description: '在帧外服务器上新建一个空项目，返回 id 和 version。',
      inputSchema: { title: z.string().optional() },
    },
    safely(async ({ title }: { title?: string }) =>
      text(await call('/projects', send('POST', { title }))),
    ),
  );

  server.registerTool(
    'engine_get_project',
    {
      title: '读服务器上的项目',
      description:
        '读服务器上的一个项目：卡片、连线、笔记、成片和音轨，和 get_project 的格式相同；修改时要带上返回的 version。',
      inputSchema: { projectId: z.string().regex(/^[a-z0-9]{1,40}$/) },
      annotations: { readOnlyHint: true },
    },
    safely(async ({ projectId }: { projectId: string }) =>
      text(await call(`/projects/${id(projectId)}`)),
    ),
  );

  server.registerTool(
    'engine_edit_project',
    {
      title: '修改服务器上的项目',
      description: `整批修改服务器上的项目，要么全部生效、要么一处都不改。必须带上 engine_get_project 返回的 version；项目在那之后被改过会返回 VERSION_CONFLICT，重新读取再改。用户正开着这个项目时，页面的自动保存可能盖掉这次修改，最好在用户没打开时改。
${OPERATIONS}`,
      inputSchema: {
        projectId: z.string().regex(/^[a-z0-9]{1,40}$/),
        version: z.string(),
        operations: z.array(z.object({ op: z.string() }).passthrough()),
      },
    },
    safely(
      async ({
        projectId,
        ...edit
      }: {
        projectId: string;
        version: string;
        operations: unknown[];
      }) => text(await call(`/projects/${id(projectId)}`, send('PATCH', edit))),
    ),
  );

  if (!mediaType) return;
  server.registerTool(
    'engine_import_media',
    {
      title: '把素材放到服务器上的项目里',
      description:
        '把一个成功的生成任务的结果（taskId，api_ 开头）或本机文件（path）放到服务器上的项目画布里，成为一张新卡片，返回 cardId 和新的 version。',
      inputSchema: {
        projectId: z.string().regex(/^[a-z0-9]{1,40}$/),
        taskId: z.string().optional(),
        path: z.string().optional().describe('本机图片、视频或音频的绝对路径'),
        name: z.string().optional().describe('卡片名'),
      },
    },
    safely(async (args: { projectId: string; taskId?: string; path?: string; name?: string }) => {
      let body: Uint8Array;
      let type: string | undefined;
      if (args.taskId) {
        const result = await engineCall(api, `/tasks/${id(args.taskId)}/result`);
        type = result.headers.get('content-type')?.split(';')[0];
        body = new Uint8Array(await result.arrayBuffer());
      } else if (args.path) {
        type = mediaType(args.path);
        body = new Uint8Array(await fs.readFile(args.path));
      } else throw new AppError('INVALID_ARGS', '要给 taskId 或 path');
      if (!type) throw new AppError('UNSUPPORTED', '只支持图片、视频、音频文件');
      const name = args.name ?? (args.path ? path.basename(args.path) : args.taskId!);
      return text(
        await call(`/projects/${id(args.projectId)}/media?name=${encodeURIComponent(name)}`, {
          method: 'POST',
          headers: { 'content-type': type },
          body,
        }),
      );
    }),
  );
}
