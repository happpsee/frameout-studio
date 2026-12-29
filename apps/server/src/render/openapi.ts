export function renderRequests(ref: (name: string) => unknown, callback: object) {
  const output = {
    width: { type: 'number', default: 1280 },
    height: { type: 'number', default: 720 },
    fps: { type: 'number', default: 30 },
    burnSubtitles: { type: 'boolean', description: '把字幕画进画面；默认是可开关的字幕轨' },
    metadata: {},
    callback,
  };
  return {
    ProjectRenderRequest: {
      type: 'object',
      properties: {
        ...output,
        version: { type: 'string', description: '选填，项目版本已变化时返回 409' },
      },
    },
    RenderRequest: {
      type: 'object',
      required: ['clips'],
      properties: {
        ...output,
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
      },
    },
  };
}
