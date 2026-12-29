import { getLocale } from '../../i18n';

// The shared client and local task engine also serve non-UI callers. Translate their known
// diagnostics at the display boundary and keep the provider's own detail and task IDs intact.
const messages: Readonly<Record<string, string>> = {
  '已取消，没有发出请求': 'Cancelled before any request was sent.',
  生成失败: 'Generation failed',
  已停止本页等待: 'Stopped waiting locally',
  '等待较久，可稍后继续查询同一任务': 'Still waiting. Check this task again later.',
  '已停止本页等待，可继续查询同一任务':
    'Stopped waiting locally. You can resume checking this task.',
  '未取得任务号，请先到供应商后台核对': 'No task ID received. Check your provider dashboard first.',
  '请输入完整的 HTTPS Base URL': 'Enter a complete HTTPS base URL.',
  'Base URL 需使用公开 HTTPS 域名，不能包含账号、查询参数或私网地址':
    'Use a public HTTPS domain without credentials, query parameters or a private network address.',
  '请填写有效的 API Key': 'Enter a valid API key.',
  请填写有效的图片提示词: 'Enter a valid image prompt.',
  请填写有效的图片模型名: 'Enter a valid image model ID.',
  请填写有效的图片尺寸: 'Enter a valid image size.',
  请填写有效的视频模型名: 'Enter a valid video model ID.',
  请填写有效的视频提示词: 'Enter a valid video prompt.',
  不支持的供应商: 'Unsupported provider.',
  不支持的请求方式: 'Unsupported request method.',
  '后端转发仅支持 OpenAI 和火山方舟官方地址；自定义接口请使用浏览器直连':
    'The relay supports official OpenAI and Volcengine Ark endpoints. Use a direct browser connection for a custom endpoint.',
  'API Key 不能包含空格或换行': 'The API key cannot contain spaces or line breaks.',
  请求参数不被模型接受: 'The model rejected the request parameters',
  'API Key 无效或已过期': 'The API key is invalid or expired',
  '此 Key 没有调用权限': 'This key does not have permission',
  接口或模型不存在: 'Endpoint or model not found',
  请求频率或账户额度受限: 'Rate or account quota limit reached',
  供应商暂时不可用: 'Provider temporarily unavailable',
  'AI 请求失败': 'AI request failed',
  供应商请求失败: 'Provider request failed',
  '供应商未返回有效的 JSON 数据': 'The provider returned invalid JSON.',
  '请求超时。供应商可能仍在执行，请先检查供应商控制台，避免重复提交。':
    'Request timed out. Check your provider dashboard before resubmitting. The original request may still be running.',
  '连接失败。请检查网络、Base URL 和服务的跨域配置。':
    'Connection failed. Check the network, base URL and the service’s CORS settings.',
  '后端转发连接失败，请稍后重试。': 'Could not connect to the relay. Try again later.',
  '连接返回的数据不符合供应商接口格式，请检查 Base URL':
    'Unexpected provider response format. Check the base URL.',
  '内容被供应商的安全审核拒绝，请调整描述或参考图后再试':
    'The provider’s safety review rejected the content. Adjust the prompt or reference images and try again.',
  '图片可能含有真人人像，被供应商的安全审核拒绝，请换一张图后再试':
    'The provider’s safety review flagged a possible real person. Try another image.',
  'ImagineArt 仅支持用自己的 Key 连接官方地址':
    'ImagineArt requires your own key and its official endpoint.',
  'ImagineArt 的公开模型列表无法验证 Key': 'The public ImagineArt model list cannot verify a key.',
  'ImagineArt 参考图格式或大小无效': 'Invalid reference image format or size for ImagineArt.',
  'ImagineArt 参考图上传失败，未提交生成请求':
    'Reference upload failed. No generation request was sent to ImagineArt.',
  '请选择内置的 ImagineArt 模型和图片比例': 'Choose a listed ImagineArt model and aspect ratio.',
  'ImagineArt 提示词最多 2000 字符': 'ImagineArt prompts can contain up to 2,000 characters.',
  '仅 ImagineArt 2.0 支持参考图，最多 3 张':
    'Choose ImagineArt 2.0 for up to three reference images.',
  'ImagineArt 图片生成失败，请查看供应商控制台':
    'Image generation failed. Check the ImagineArt dashboard.',
  '参考图最多 10 张': 'Use up to 10 reference images.',
  '参考图需为公开 HTTPS 图片或 Base64 图片': 'References must be public HTTPS or Base64 images.',
  '参考图仅支持 OpenAI 与火山方舟官方接口':
    'Reference images require an official OpenAI or Volcengine Ark endpoint.',
  '生成请求未返回图片，请检查模型能力与响应格式':
    'No image was returned. Check the model capabilities and response format.',
  供应商返回的图片地址或编码无效: 'The provider returned an invalid image URL or encoding.',
  '此配置不提供 OpenAI 视频调用，请选择火山方舟或提供视频服务的兼容接口':
    'For video, select Volcengine Ark or a compatible video endpoint.',
  '视频时长需为 1 到 30 秒之间的整数':
    'Video duration must be a whole number from 1 to 30 seconds.',
  '此兼容视频协议仅支持 16:9 或 9:16，请调整视频比例':
    'This video protocol only supports 16:9 and 9:16. Change the aspect ratio.',
  '供应商未返回有效的视频任务 ID': 'The provider did not return a valid video task ID.',
  供应商返回了未知的视频任务状态: 'Unknown video task status',
  视频任务未完成: 'Video task did not finish',
  '首帧需为公开 HTTPS 图片或 Base64 图片':
    'The first frame must be a public HTTPS or Base64 image.',
  '参考图和参考音频只支持火山方舟，且不能和首帧同时使用':
    'Image and audio references require Volcengine Ark. Remove the first frame to use them.',
  '参考图最多 30 张，参考音频最多 10 段': 'Use up to 30 reference images and 10 audio clips.',
  '参考音频需为 Base64 的 wav 或 mp3': 'Reference audio must be a Base64 WAV or MP3.',
  '视频任务 ID 无效': 'Invalid video task ID.',
  已完成的视频任务没有返回视频地址: 'The completed video task returned no video URL.',
  视频下载接口未返回有效的视频文件: 'The video download endpoint returned an invalid file.',
  '应用在生成过程中退出，供应商可能已经完成并计费':
    'The app quit during generation. The provider may have completed and billed the request.',
  '执行中断，供应商可能已经处理了这次请求':
    'Execution was interrupted. The provider may have processed the request.',
  '任务 ID 无效': 'Invalid task ID.',
  任务缺少生成内容: 'The task has no generation input.',
  '无法确认原任务的付款来源，未发出请求。请确认付款来源后重新生成':
    'No request sent. Confirm the original payment source before trying again.',
  只有排队中的任务可以取消: 'Only queued tasks can be cancelled.',
  任务还没有结束: 'The task has not finished.',
  找不到这个任务: 'Task not found.',
  供应商返回生成失败: 'The provider reported that generation failed.',
  '供应商没有给出明确结果，可能已经生成并计费，未自动重试。请先到供应商控制台确认，再决定是否重新生成':
    'The provider did not confirm the outcome and may have billed the request. No automatic retry was made. Check the provider dashboard before generating again.',
  '图片可能已经生成并计费，但没能保存到本机。请检查网络和磁盘空间，再决定是否重新生成':
    'The image may have been generated and billed but could not be saved locally. Check your network and disk space before generating again.',
  '视频已经生成并计费，但没能保存到本机。请检查网络和磁盘空间，可到供应商控制台下载':
    'The video was generated and billed but could not be saved locally. Check your network and disk space or download it from the provider dashboard.',
  生成参数不正确: 'Invalid generation settings.',
  参考图格式不正确: 'Invalid reference image format.',
  参考素材格式不正确: 'Invalid reference format.',
  请求格式不正确: 'Invalid request format.',
  模型名无效: 'Invalid model ID.',
  任务还没有结果: 'The task has no result yet.',
  '结果文件不存在，请重新生成': 'The result file is missing. Generate it again.',
  '请先填写 API Key': 'Enter an API key first.',
  'API Key 不能包含空白或控制字符': 'The API key contains whitespace or control characters.',
  不支持此接口或请求方式: 'Unsupported endpoint or request method.',
  '此转发仅支持 OpenAI 和火山方舟官方接口':
    'The relay only supports official OpenAI and Volcengine Ark endpoints.',
  查询请求不能包含请求正文: 'Polling requests must not include a body.',
  '生成请求正文必须是 JSON 对象': 'The generation request body must be a JSON object.',
};

export function displayProviderError(message: string): string {
  if (getLocale() !== 'en') return message;
  if (Object.hasOwn(messages, message)) return messages[message];
  const split = message.indexOf('：');
  const prefix = message.slice(0, split);
  if (split >= 0 && Object.hasOwn(messages, prefix))
    return messages[prefix] + ': ' + displayProviderError(message.slice(split + 1));
  const missingResult =
    /^没能查到视频结果，任务可能仍在供应商那里完成并计费。任务号 ([\w-]+)，可到供应商控制台查看$/.exec(
      message,
    );
  if (missingResult)
    return `Video status unavailable. The provider may still finish and bill this task. Check task ${missingResult[1]} in the provider dashboard.`;
  const http = /^供应商请求失败（HTTP (\d+)）$/.exec(message);
  if (http) return `Provider request failed (HTTP ${http[1]})`;
  return message;
}
