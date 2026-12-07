// 万相 videos on 阿里云百炼 (DashScope). How a task is asked for and read is in
// manifest/wan-video.json; what is left here is what the relay and pricing need to know.
// Prices and parameters: help.aliyun.com/zh/model-studio (图生视频-基于首帧 API, 模型价格).

export const WAN_SUBMIT_PATH = '/services/aigc/video-generation/video-synthesis';
export const WAN_DEFAULT_MODEL = 'wan2.6-i2v-flash';
/** DashScope runs video tasks only asynchronously, and says so with this header. */
export const WAN_ASYNC_HEADER = { 'X-DashScope-Async': 'enable' } as const;
