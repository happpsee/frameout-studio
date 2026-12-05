import { expect, it, vi } from 'vitest';
import { comfyUpscale } from './comfy-upscale.ts';

const png = (size: number) => {
  const bytes = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(size, 16);
  bytes.writeUInt32BE(size, 20);
  return Uint8Array.from(bytes).buffer;
};
it('runs the selected ComfyUI model through a temporary image and fetches its own larger output', async () => {
  const trace: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    expect(target.origin).toBe('http://127.0.0.1:48188');
    expect(init?.redirect).toBe('error');
    trace.push(target.pathname);
    if (target.pathname.includes('/object_info/'))
      return Response.json({
        UpscaleModelLoader: {
          input: { required: { model_name: ['COMBO', { options: ['local.safetensors'] }] } },
        },
      });
    if (target.pathname === '/upload/image') {
      const data = init!.body as FormData;
      expect(data.get('type')).toBe('temp');
      return Response.json({ type: 'temp', name: (data.get('image') as File).name, subfolder: '' });
    }
    if (target.pathname === '/prompt') {
      const graph = JSON.parse(String(init?.body)).prompt;
      expect(Object.values(graph).map(n => (n as { class_type: string }).class_type)).toEqual([
        'LoadImage',
        'UpscaleModelLoader',
        'ImageUpscaleWithModel',
        'PreviewImage',
      ]);
      expect(graph['2'].inputs.model_name).toBe('local.safetensors');
      return Response.json({ prompt_id: 'my-job' });
    }
    if (target.pathname === '/history/my-job')
      return Response.json({
        'my-job': {
          outputs: { '4': { images: [{ filename: 'preview.png', subfolder: '', type: 'temp' }] } },
        },
      });
    expect(target.searchParams.get('type')).toBe('temp');
    return new Response(png(64));
  });
  const out = await comfyUpscale(fetchImpl).run(48188, 'local.safetensors', 'test_job', png(16));
  expect(Buffer.from(out).readUInt32BE(16)).toBe(64);
  expect(trace).toEqual([
    '/object_info/UpscaleModelLoader',
    '/upload/image',
    '/prompt',
    '/history/my-job',
    '/view',
  ]);
});
it('accepts older model lists and stops before upload when the selected model is unavailable', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    Response.json({ UpscaleModelLoader: { input: { required: { model_name: [['old.pth']] } } } }),
  );
  const service = comfyUpscale(fetchImpl);
  await expect(service.models(8188)).resolves.toEqual(['old.pth']);
  await expect(service.run(8188, 'gone.pth', 'test_job', png(16))).rejects.toThrow('已不可用');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  await expect(service.models(0)).rejects.toThrow('端口');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
