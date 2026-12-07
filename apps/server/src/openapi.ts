// The engine API's description, served at /api/v1/openapi.json for other systems to generate
// clients from. Keep it in step with public-api.ts.
const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const error = { description: '出错', ...json(ref('Error')) };
const taskId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

export const OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'FRAMEOUT engine API',
    version: '1.0.0',
    description:
      '用令牌生成图片和视频。任务异步执行：提交后拿到任务，轮询 GET /tasks/{id} 直到 succeeded，再取 /tasks/{id}/result。',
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
      ErrorBody: {
        type: 'object',
        properties: { code: { type: 'string' }, message: { type: 'string' } },
      },
      Error: { type: 'object', properties: { error: ref('ErrorBody') } },
    },
  },
};
