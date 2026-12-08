// The engine API's description, served at /api/v1/openapi.json for other systems to generate
// clients from. Keep it in step with public-api.ts.
const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const error = { description: '出错', ...json(ref('Error')) };
const CALLBACK = {
  type: 'string',
  format: 'uri',
  description: '结束后把结果 POST 到这里（服务器需设置 FRAMEOUT_CALLBACK_SECRET）',
};
const taskId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

export const OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'FRAMEOUT engine API',
    version: '1.0.0',
    description:
      '用令牌生成图片和视频。任务异步执行：提交后拿到任务，轮询 GET /tasks/{id} 直到 succeeded，再取 /tasks/{id}/result。' +
      '也可以在提交时带 callback 地址：结束（成功、失败或取消）后服务器 POST {type: "task"|"render", data: 任务或渲染} 过去，' +
      '头 X-Frameout-Signature: t=<秒>,v1=<HMAC-SHA256(FRAMEOUT_CALLBACK_SECRET, "<秒>.<请求体>") 的十六进制>；' +
      '没回 2xx 会在 5 秒、30 秒、2 分钟后重试。' +
      '开了帧外账号的服务器也接受个人令牌（fo_pat_…，在帧外账号里创建），并可读写这个人保存在服务器上的画布项目（/projects）。',
  },
  servers: [{ url: '/api/v1' }],
  security: [{ bearer: [] }],
  paths: {
    '/images': {
      post: {
        summary: '生成图片',
        requestBody: { required: true, ...json(ref('ImageRequest')) },
        responses: { 202: { description: '已排队', ...json(ref('Task')) }, 400: error, 401: error },
      },
    },
    '/videos': {
      post: {
        summary: '生成视频',
        requestBody: { required: true, ...json(ref('VideoRequest')) },
        responses: { 202: { description: '已排队', ...json(ref('Task')) }, 400: error, 401: error },
      },
    },
    '/tasks': {
      get: {
        summary: '自己的任务',
        responses: {
          200: {
            description: '任务列表',
            ...json({
              type: 'object',
              properties: { tasks: { type: 'array', items: ref('Task') } },
            }),
          },
        },
      },
    },
    '/tasks/{id}': {
      parameters: [taskId],
      get: {
        summary: '查任务',
        responses: { 200: { description: '任务', ...json(ref('Task')) }, 404: error },
      },
      delete: {
        summary: '用完了，删掉任务和结果文件',
        responses: { 204: { description: '已删除' }, 404: error, 409: error },
      },
    },
    '/tasks/{id}/cancel': {
      parameters: [taskId],
      post: {
        summary: '取消排队中的任务',
        responses: { 200: { description: '已取消', ...json(ref('Task')) }, 409: error },
      },
    },
    '/tasks/{id}/result': {
      parameters: [taskId],
      get: {
        summary: '取结果文件（图片或 MP4）',
        responses: {
          200: {
            description: '文件',
            content: { 'image/*': {}, 'video/mp4': {} },
          },
          409: error,
        },
      },
    },
    '/files': {
      post: {
        summary: '上传素材（图片、视频、音频），供渲染使用',
        requestBody: { required: true, content: { 'image/*': {}, 'video/*': {}, 'audio/*': {} } },
        responses: {
          201: {
            description: '已保存',
            ...json({
              type: 'object',
              properties: {
                id: { type: 'string' },
                mime: { type: 'string' },
                size: { type: 'number' },
              },
            }),
          },
          400: error,
        },
      },
    },
    '/files/{id}': {
      parameters: [taskId],
      delete: { summary: '删除素材', responses: { 204: { description: '已删除' }, 404: error } },
    },
    '/renders': {
      post: {
        summary: '把片段、音乐、字幕渲染成 MP4',
        requestBody: { required: true, ...json(ref('RenderRequest')) },
        responses: {
          202: { description: '已排队', ...json(ref('Render')) },
          400: error,
          404: error,
        },
      },
      get: {
        summary: '自己的渲染',
        responses: {
          200: {
            description: '列表',
            ...json({
              type: 'object',
              properties: { renders: { type: 'array', items: ref('Render') } },
            }),
          },
        },
      },
    },
    '/renders/{id}': {
      parameters: [taskId],
      get: {
        summary: '查渲染',
        responses: { 200: { description: '渲染', ...json(ref('Render')) }, 404: error },
      },
      delete: {
        summary: '删除渲染和成片',
        responses: { 204: { description: '已删除' }, 409: error },
      },
    },
    '/renders/{id}/result': {
      parameters: [taskId],
      get: {
        summary: '取成片 MP4',
        responses: { 200: { description: '成片', content: { 'video/mp4': {} } }, 409: error },
      },
    },
    '/projects': {
      get: {
        summary: '自己的画布项目（只限个人令牌）',
        responses: { 200: { description: '项目列表', ...json(ref('ProjectList')) }, 403: error },
      },
      post: {
        summary: '新建项目',
        requestBody: json({ type: 'object', properties: { title: { type: 'string' } } }),
        responses: {
          201: {
            description: '已建好',
            ...json({
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                version: { type: 'string' },
              },
            }),
          },
          403: error,
        },
      },
    },
    '/projects/{id}': {
      parameters: [taskId],
      get: {
        summary: '读项目：卡片、连线、笔记、成片和音轨；version 用于修改',
        responses: { 200: { description: '项目', ...json({ type: 'object' }) }, 404: error },
      },
      patch: {
        summary: '修改项目，操作和帧外插件的 edit_project 相同；整批成功或整批不改',
        requestBody: {
          required: true,
          ...json({
            type: 'object',
            required: ['version', 'operations'],
            properties: {
              version: { type: 'string', description: '读到的版本；项目已被改过时返回 409' },
              operations: { type: 'array', items: { type: 'object' } },
            },
          }),
        },
        responses: {
          200: { description: '新版本和每个操作的结果', ...json({ type: 'object' }) },
          400: error,
          404: error,
          409: error,
        },
      },
    },
    '/projects/{id}/media': {
      parameters: [taskId, { name: 'name', in: 'query', schema: { type: 'string' } }],
      post: {
        summary: '把图片、视频或音频放到画布上，成为一张新卡片',
        requestBody: { required: true, content: { 'image/*': {}, 'video/*': {}, 'audio/*': {} } },
        responses: {
          201: {
            description: '新卡片',
            ...json({
              type: 'object',
              properties: { cardId: { type: 'string' }, version: { type: 'string' } },
            }),
          },
          400: error,
          404: error,
        },
      },
    },
  },
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    schemas: {
      Common: {
        type: 'object',
        required: ['provider', 'model', 'prompt'],
        properties: {
          provider: { type: 'string', examples: ['ark', 'dashscope', 'kling', 'minimax', 'vidu'] },
          model: { type: 'string' },
          prompt: { type: 'string' },
          metadata: { description: '调用方自己的数据，原样存着、原样返回' },
          callback: CALLBACK,
        },
      },
      ImageRequest: {
        allOf: [
          ref('Common'),
          {
            type: 'object',
            required: ['size'],
            properties: {
              size: { type: 'string', examples: ['2K', '1024x1024'] },
              references: {
                type: 'array',
                items: { type: 'string' },
                description: '参考图：data URL 或公网 HTTPS 地址',
              },
            },
          },
        ],
      },
      VideoRequest: {
        allOf: [
          ref('Common'),
          {
            type: 'object',
            required: ['ratio', 'resolution', 'duration'],
            properties: {
              ratio: { type: 'string', examples: ['16:9', '9:16'] },
              resolution: { type: 'string', examples: ['720p', '1080p'] },
              duration: { type: 'number', examples: [5] },
              reference: { type: 'string', description: '首帧' },
              lastFrame: { type: 'string', description: '尾帧（需要首帧）' },
              images: { type: 'array', items: { type: 'string' }, description: '参考图 @图像N' },
              audios: { type: 'array', items: { type: 'string' }, description: '参考音频 @音频N' },
            },
          },
        ],
      },
      Task: {
        type: 'object',
        required: ['id', 'kind', 'provider', 'model', 'status', 'createdAt'],
        properties: {
          id: { type: 'string' },
          kind: { enum: ['image', 'video'] },
          provider: { type: 'string' },
          model: { type: 'string' },
          status: {
            enum: ['queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled'],
            description: 'interrupted：结果不明，服务商可能已经生成并计费',
          },
          progress: { type: 'number' },
          error: ref('ErrorBody'),
          metadata: {},
          createdAt: { type: 'number', description: '毫秒时间戳' },
          finishedAt: { type: 'number' },
        },
      },
      Source: {
        oneOf: [
          {
            type: 'object',
            required: ['task'],
            properties: { task: { type: 'string', description: '已完成的生成任务' } },
          },
          {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string', description: '上传的素材' } },
          },
        ],
      },
      RenderRequest: {
        type: 'object',
        required: ['clips'],
        properties: {
          width: { type: 'number', default: 1280 },
          height: { type: 'number', default: 720 },
          fps: { type: 'number', default: 30 },
          clips: {
            type: 'array',
            items: {
              type: 'object',
              required: ['source'],
              properties: {
                source: ref('Source'),
                start: { type: 'number', description: '从素材第几秒开始' },
                end: { type: 'number' },
                duration: { type: 'number', description: '图片停留几秒，默认 3' },
                fadeIn: { type: 'number' },
                fadeOut: { type: 'number' },
                volume: { type: 'number', default: 1 },
              },
            },
          },
          music: {
            type: 'object',
            required: ['source'],
            description: '背景音乐，循环铺满整片',
            properties: {
              source: ref('Source'),
              volume: { type: 'number', default: 0.3 },
              fadeIn: { type: 'number' },
              fadeOut: { type: 'number' },
            },
          },
          subtitles: {
            type: 'array',
            items: {
              type: 'object',
              required: ['start', 'end', 'text'],
              properties: {
                start: { type: 'number' },
                end: { type: 'number' },
                text: { type: 'string' },
              },
            },
          },
          burnSubtitles: { type: 'boolean', description: '把字幕画进画面；默认是可开关的字幕轨' },
          metadata: {},
          callback: CALLBACK,
        },
      },
      Render: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { enum: ['queued', 'running', 'succeeded', 'failed'] },
          error: ref('ErrorBody'),
          metadata: {},
          createdAt: { type: 'number' },
          finishedAt: { type: 'number' },
        },
      },
      ProjectList: {
        type: 'object',
        properties: {
          projects: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                updatedAt: { type: 'number' },
                cardCount: { type: 'number' },
                shotCount: { type: 'number' },
                durationSeconds: { type: 'number' },
              },
            },
          },
        },
      },
      ErrorBody: {
        type: 'object',
        properties: { code: { type: 'string' }, message: { type: 'string' } },
      },
      Error: { type: 'object', properties: { error: ref('ErrorBody') } },
    },
  },
};
