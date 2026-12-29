export class AIError extends Error {
  code: string;
  status: number;
  requestId?: string;
  /** The provider's own error code, when it gave one. */
  upstreamCode?: string;
  constructor(
    message: string,
    {
      code = 'AI_ERROR',
      status = 0,
      requestId = '',
      upstreamCode = '',
    }: { code?: string; status?: number; requestId?: string; upstreamCode?: string } = {},
  ) {
    super(message);
    this.name = 'AIError';
    this.code = code;
    this.status = status;
    if (requestId) this.requestId = requestId;
    if (upstreamCode) this.upstreamCode = upstreamCode;
  }
}

export const UNKNOWN_MESSAGE =
  '供应商没有给出明确结果，可能已经生成并计费，未自动重试。请先到供应商控制台确认，再决定是否重新生成';
