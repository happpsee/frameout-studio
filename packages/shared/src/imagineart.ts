// https://platform.imagine.art/docs — the paid POST is deliberately outside both polling loops.
import type { ImageResult } from './ai-client.ts';
import { AIError, UNKNOWN_MESSAGE } from './ai-error.ts';
import { IMAGINEART_IMAGE as manifest, imagineArtId } from './manifest/image.ts';

type Request = (
  path: string,
  method: 'GET' | 'POST',
  body: unknown,
  options: { signal?: AbortSignal },
) => Promise<{ json?: unknown; requestId: string }>;
interface Options {
  request: Request;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  resultUrl: (value: unknown) => string;
  prompt: string;
  model: string;
  size: string;
  references: string[];
}

function dataOf(json: unknown) {
  const data = (json as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data !== 'object')
    throw new AIError(UNKNOWN_MESSAGE, { code: 'INVALID_RESPONSE' });
  return data;
}

function wait(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function poll({ request, signal }: Options, id: string, upload: boolean) {
  const path = (upload ? manifest.uploadPoll : manifest.poll).replace('{id}', id);
  const interval = upload ? manifest.uploadIntervalMs : manifest.intervalMs;
  const attempts = upload ? 30 : 200;
  let failures = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await wait(interval, signal);
    let reply;
    try {
      reply = await request(path, 'GET', undefined, { signal });
      failures = 0;
    } catch (error) {
      if (!(error instanceof AIError)) throw error;
      // A file may report HTTP 500 while ImagineArt is processing its bytes.
      if (upload && error.status === 500) continue;
      const transient =
        error.status === 429 ||
        error.status >= 500 ||
        error.code === 'NETWORK_ERROR' ||
        error.code === 'TIMEOUT';
      if (!transient || ++failures > 2) throw error;
      continue;
    }
    const data = dataOf(reply.json);
    if (data.id !== undefined && data.id !== id) break;
    if (upload) {
      if (data.status === 'finished') return data;
      if (data.status === 'error') break;
    } else {
      if (data.status === 'completed' || data.status === 'failed') return data;
      if (data.status !== 'pending' && data.status !== 'processing') break;
    }
  }
  throw new AIError(UNKNOWN_MESSAGE, { code: 'INVALID_RESPONSE' });
}

function decodeReference(value: string) {
  if (value.startsWith('https://') && value.length <= 2048) return value;
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s.exec(value);
  if (match) {
    try {
      const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
      if (bytes.length && bytes.length <= 100_000_000) return { type: match[1], bytes };
    } catch {
      // Reject invalid base64 before creating any uploads.
    }
  }
  throw new AIError('ImagineArt 参考图格式或大小无效', { code: 'CONFIG_REFERENCE' });
}

async function uploadReference(options: Options, reference: ReturnType<typeof decodeReference>) {
  if (typeof reference === 'string') return reference;
  const { request, fetchImpl, signal, timeoutMs } = options;
  const { type, bytes } = reference;
  try {
    const { json } = await request(
      manifest.upload,
      'POST',
      { content_type: type, content_length: bytes.length },
      { signal },
    );
    const { id, upload_url } = dataOf(json);
    if (!imagineArtId(id) || typeof upload_url !== 'string') throw new Error();
    const url = new URL(upload_url);
    if (url.origin !== 'https://upload.imagine.art' || url.username || url.password)
      throw new Error();
    // Signed upload only. Never send the API key or cookies to the upload host.
    const timeout = AbortSignal.timeout(timeoutMs || 60_000);
    const response = await fetchImpl(url.href, {
      method: 'PUT',
      body: bytes,
      headers: { 'Content-Type': type },
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error();
    await poll(options, id, true);
    return `https://asset.imagine.art/processed/${id}`;
  } catch {
    signal?.throwIfAborted();
    throw new AIError('ImagineArt 参考图上传失败，未提交生成请求', { code: 'UPLOAD_FAILED' });
  }
}

export async function generateImagineArt(options: Options): Promise<ImageResult> {
  const { model, prompt, size, references, request, signal, resultUrl } = options;
  if (!Object.hasOwn(manifest.models, model) || !manifest.sizes.includes(size))
    throw new AIError('请选择内置的 ImagineArt 模型和图片比例', { code: 'CONFIG_VALUE' });
  if (Array.from(prompt).length > manifest.maxPrompt)
    throw new AIError('ImagineArt 提示词最多 2000 字符', { code: 'CONFIG_VALUE' });
  if (
    references.length &&
    (model !== manifest.defaultModel || references.length > manifest.maxReferences)
  )
    throw new AIError('仅 ImagineArt 2.0 支持参考图，最多 3 张', { code: 'CONFIG_REFERENCE' });

  const images = [];
  for (const reference of references.map(decodeReference))
    images.push(await uploadReference(options, reference));
  const body = {
    model: images.length ? manifest.editModel : model,
    input: { prompt, aspect_ratio: size, ...(images.length && { image_urls: images }) },
  };
  let submitted = false;
  try {
    const { json, requestId } = await request(manifest.create, 'POST', body, { signal });
    submitted = true;
    const { id } = dataOf(json);
    if (!imagineArtId(id)) throw new AIError(UNKNOWN_MESSAGE, { code: 'INVALID_RESPONSE' });
    const result = await poll(options, id, false);
    if (result.status === 'failed')
      throw new AIError('ImagineArt 图片生成失败，请查看供应商控制台', {
        code: 'GENERATION_FAILED',
      });
    const src = Array.isArray(result.images) && resultUrl(result.images[0]?.url);
    if (!src) throw new AIError(UNKNOWN_MESSAGE, { code: 'INVALID_RESPONSE' });
    return { src, provider: 'imagineart', kind: 'image', model, ...(requestId && { requestId }) };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof AIError) {
      if (error.code === 'GENERATION_FAILED') throw error;
      if (!submitted && error.status >= 400 && error.status < 500 && error.status !== 408)
        throw error;
    }
    // A failed status check does not mean the generation failed. Do not suggest resubmission.
    throw new AIError(UNKNOWN_MESSAGE, { code: 'INVALID_RESPONSE' });
  }
}
