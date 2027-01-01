export const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const error = { description: '出错', ...json(ref('Error')) };

export const unavailable = { ...error, description: 'USAGE_UNAVAILABLE，无法核对生成用量' };
export const submitted = {
  202: { description: '已排队', ...json(ref('Task')) },
  400: error,
  401: error,
  429: {
    ...error,
    description:
      '未创建任务。CONCURRENCY_LIMIT_EXCEEDED 表示当前调用方并发已满，DAILY_LIMIT_EXCEEDED 表示当天提交次数已用完，API_CAPACITY_EXCEEDED 表示引擎总名额已满或暂停接收新任务。图片、视频共用额度。',
  },
  503: unavailable,
};

const cap = { type: ['integer', 'null'], minimum: 0, description: 'null 表示不限' };
export const usage = {
  200: {
    description: '当前令牌所属调用方的图片和视频生成用量',
    ...json({
      type: 'object',
      required: ['caller', 'date', 'active', 'submitted', 'limits'],
      properties: {
        caller: { type: 'string' },
        date: { type: 'string', format: 'date', description: 'UTC 日期，每日零点重置提交次数' },
        active: { type: 'integer', minimum: 0, description: '排队或执行中的任务，含跨天任务' },
        submitted: {
          type: 'integer',
          minimum: 0,
          description: '当天已受理的生成任务数，含失败、中断、取消和已删除的任务',
        },
        limits: {
          type: 'object',
          required: ['concurrent', 'daily'],
          properties: { concurrent: cap, daily: cap },
        },
      },
    }),
  },
  401: error,
  503: unavailable,
};
