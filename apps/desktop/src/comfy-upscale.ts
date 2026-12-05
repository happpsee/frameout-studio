import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { types } from 'node:util';
import { prepareClip, videoTools } from './comfy-video.ts';
import { upscaleGraph, videoNodes } from './comfy-graph.ts';
import { MAX_MEDIA_BYTES } from '@frameout/shared';

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
function dimensions(bytes: Buffer) {
  if (bytes.length < 33 || !bytes.subarray(0, 16).equals(pngHeader))
    throw new Error('图片不是有效的 PNG 文件。');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}
function loopback(port: unknown) {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('请填写本机 ComfyUI 端口（1024–65535）。');
  return 'http://127.0.0.1:' + port;
}
async function bytesOf(response: Response, limit: number) {
  if (!response.ok)
    throw new Error('本机 ComfyUI 返回 HTTP ' + response.status + '，请检查服务或工作流节点。');
  if (!response.body || Number(response.headers.get('content-length')) > limit)
    throw new Error('ComfyUI 输出超过可导入大小，或没有返回内容。');
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('ComfyUI 输出超过可导入大小。');
      }
      parts.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts, size);
}
function connection(fetchImpl: typeof fetch) {
  async function read(base: string, route: string, signal: AbortSignal, init?: RequestInit) {
    let reply: Response;
    try {
      reply = await fetchImpl(base + route, {
        ...init,
        signal,
        redirect: 'error',
        credentials: 'omit',
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new Error('无法连接这个本机端口，请先启动 ComfyUI 并核对端口。', { cause: e });
    }
    return reply;
  }
  async function json(base: string, route: string, signal: AbortSignal, init?: RequestInit) {
    const buffer = await bytesOf(await read(base, route, signal, init), 2 * 1024 * 1024);
    try {
      return object(JSON.parse(buffer.toString('utf8')));
    } catch {
      throw new Error('该端口未返回有效的 ComfyUI 数据。');
    }
  }
  async function models(port: unknown, signal = AbortSignal.timeout(10000)) {
    const data = await json(loopback(port), '/object_info/UpscaleModelLoader', signal);
    const input = object(object(data.UpscaleModelLoader).input);
    const field = object(input.required).model_name;
    if (!Array.isArray(field)) throw new Error('该服务缺少 UpscaleModelLoader 节点。');
    const choices = Array.isArray(field[0]) ? field[0] : object(field[1]).options;
    return (Array.isArray(choices) ? choices : []).filter(
      (x): x is string => typeof x === 'string' && !!x && x.length <= 512,
    );
  }
  async function checkVideo(port: unknown, signal = AbortSignal.timeout(10000)) {
    const base = loopback(port);
    await videoTools();
    await Promise.all(
      videoNodes.map(async name => {
        const data = await json(base, '/object_info/' + name, signal);
        if (!data[name])
          throw new Error('该 ComfyUI 缺少视频节点 ' + name + '。图片超分仍可使用。');
      }),
    );
  }
  return { models, checkVideo, json, read };
}
export function comfyUpscale(fetchImpl: typeof fetch = fetch) {
  const jobs = new Map<string, AbortController>();
  const { models, checkVideo, json, read } = connection(fetchImpl);
  async function render(
    base: string,
    model: string,
    image: ArrayBuffer,
    video: boolean,
    signal: AbortSignal,
  ) {
    const filename = 'frameout-' + randomUUID() + (video ? '.mp4' : '.png');
    const form = new FormData();
    form.set('type', 'temp');
    form.set('image', new Blob([image], { type: video ? 'video/mp4' : 'image/png' }), filename);
    const upload = await json(base, '/upload/image', signal, { method: 'POST', body: form });
    if (upload.name !== filename || upload.type !== 'temp' || upload.subfolder)
      throw new Error('ComfyUI 未确认上传的临时输入图。');
    const graph = upscaleGraph(filename, model, video);
    const submitted = await json(base, '/prompt', signal, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: graph }),
    });
    const task = submitted.prompt_id;
    if (typeof task !== 'string' || !/^[-\w]{1,100}$/.test(task))
      throw new Error('ComfyUI 没有接受超分工作流。');
    for (;;) {
      const history = await json(base, '/history/' + task, signal);
      if (history[task]) {
        const entry = object(history[task]);
        const outputs = object(object(entry.outputs)[video ? '6' : '4']).images;
        const file = object(Array.isArray(outputs) ? outputs[0] : undefined);
        const subfolder = video ? 'frameout' : '';
        const type = video ? 'output' : 'temp';
        const valid = video ? /^frameout-[a-f\d-]+_\d+_\.mp4$/i : /^[-\w. ]+\.png$/i;
        if (
          typeof file.filename !== 'string' ||
          !valid.test(file.filename) ||
          file.filename.includes('..') ||
          file.subfolder !== subfolder ||
          file.type !== type
        )
          throw new Error('ComfyUI 未生成预期输出，请检查该实例的任务历史。');
        const query = new URLSearchParams({ filename: file.filename, type, subfolder });
        const result = await bytesOf(await read(base, '/view?' + query, signal), MAX_MEDIA_BYTES);
        return result;
      }
      await delay(750, undefined, { signal });
    }
  }
  async function run(
    port: unknown,
    model: unknown,
    id: unknown,
    image: unknown,
    video = false,
  ): Promise<ArrayBuffer> {
    const base = loopback(port);
    if (typeof id !== 'string' || !/^\w{8,80}$/.test(id) || jobs.has(id))
      throw new Error('超分任务标识无效或已经在运行。');
    if (typeof model !== 'string' || !model || model.length > 512)
      throw new Error('请选择已安装的超分模型。');
    if (!types.isArrayBuffer(image) || !image.byteLength || image.byteLength > MAX_MEDIA_BYTES)
      throw new Error('请选择项目大小限制内的素材文件。');
    const [width, height] = video ? [0, 0] : dimensions(Buffer.from(image));
    if (!video && (!width || !height || width * height > 16_777_216))
      throw new Error('单张输入图最多 1677 万像素，请先切分较大的图像。');
    let clip: Awaited<ReturnType<typeof prepareClip>> | undefined;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15 * 60_000)]);
    jobs.set(id, stop);
    try {
      if (!(await models(port, signal)).includes(model))
        throw new Error('所选模型已不可用，请重新读取模型列表。');
      if (video) {
        await checkVideo(port, signal);
        clip = await prepareClip(Buffer.from(image), signal);
      }
      if (clip) return await clip.process(part => render(base, model, part, true, signal));
      const result = await render(base, model, image, false, signal);
      const [w, h] = dimensions(result);
      if (w <= width || h <= height) throw new Error('所选模型没有放大图像，请选择超分模型。');
      return Uint8Array.from(result).buffer;
    } catch (e) {
      if (signal.aborted)
        throw new Error(
          stop.signal.aborted ? '已停止等待超分任务。' : '超分等待超时，请检查 ComfyUI 任务历史。',
          { cause: e },
        );
      throw e;
    } finally {
      jobs.delete(id);
      await clip?.close();
    }
  }
  return {
    models: (port: unknown) => models(port),
    run: (port: unknown, model: unknown, id: unknown, image: unknown) =>
      run(port, model, id, image),
    runVideo: (port: unknown, model: unknown, id: unknown, media: unknown) =>
      run(port, model, id, media, true),
    checkVideo: (port: unknown) => checkVideo(port),
    stop: (id: unknown) => {
      if (typeof id === 'string') jobs.get(id)?.abort();
    },
  };
}
