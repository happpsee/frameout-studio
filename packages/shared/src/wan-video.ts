// 万相 videos on 阿里云百炼 (DashScope): a task is created, then asked about until it ends.
// A first frame picks the image-to-video model; without one, the text-to-video model.
// Prices and parameters: help.aliyun.com/zh/model-studio (图生视频-基于首帧 API, 模型价格).

export const WAN_SUBMIT_PATH = '/services/aigc/video-generation/video-synthesis';
export const wanTaskPath = (id: string) => '/tasks/' + id;
export const WAN_DEFAULT_MODEL = 'wan2.6-i2v-flash';
/** DashScope runs video tasks only asynchronously, and says so with this header. */
export const WAN_ASYNC_HEADER = { 'X-DashScope-Async': 'enable' } as const;

const TEXT_SIZES: Record<string, string> = {
  '16:9': '1280*720',
  '9:16': '720*1280',
  '1:1': '960*960',
  '4:3': '1088*832',
  '3:4': '832*1088',
};

/** The request that creates a task. */
export function wanVideoBody(o: {
  model: string;
  prompt: string;
  /** The first frame, as a data URL or a public HTTPS URL. */
  reference?: string;
  /** A voice for the clip to speak with, as a data URL or a public HTTPS URL. */
  audio?: string;
  duration: number;
  resolution: string;
  ratio: string;
}) {
  const resolution = /1080/.test(o.resolution) ? '1080P' : '720P';
  const duration = Math.max(2, Math.min(15, Math.round(o.duration)));
  if (o.reference)
    return {
      model: o.model.includes('i2v') ? o.model : WAN_DEFAULT_MODEL,
      input: { prompt: o.prompt, img_url: o.reference, ...(o.audio && { audio_url: o.audio }) },
      // The director writes full prompts; the service's own rewrite would only change them.
      parameters: { resolution, duration, prompt_extend: false, watermark: false },
    };
  const size = TEXT_SIZES[o.ratio] ?? TEXT_SIZES['16:9'];
  return {
    model: 'wan2.6-t2v',
    input: { prompt: o.prompt, ...(o.audio && { audio_url: o.audio }) },
    parameters: {
      size: resolution === '1080P' ? size.replace(/\d+/g, n => String(Math.round(+n * 1.5))) : size,
      duration,
      prompt_extend: false,
      watermark: false,
    },
  };
}

/** A task as the shared video reader expects it: id, lower-case status, video URL, error. */
export function wanTask(json: unknown) {
  const output = (json as { output?: Record<string, unknown> } | null)?.output ?? {};
  const status = String(output.task_status ?? 'PENDING').toLowerCase();
  return {
    task_id: output.task_id,
    status: status === 'unknown' ? 'expired' : status,
    video_url: output.video_url,
    ...(output.code || output.message
      ? { error: { code: output.code, message: output.message || output.code } }
      : {}),
  };
}
