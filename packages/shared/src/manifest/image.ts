import { evaluate, type Json } from './expression.ts';
import imagineArt from './imagineart-image.json' with { type: 'json' };
import falFlux from './fal-flux-image.json' with { type: 'json' };

interface ImageManifest {
  model: string;
  authScheme: string;
  path: string;
  sizes: string[];
  body: Json;
  result: Json;
}

/** Only built-in image manifests are eligible for the relay. */
export const FLUX_IMAGE: ImageManifest = falFlux;

export function imageManifestBody(manifest: ImageManifest, prompt: string, size: string) {
  const [width, height] = size.split('x').map(Number);
  return evaluate(manifest.body, { request: { prompt, width, height } });
}

export function imageManifestResult(manifest: ImageManifest, response: unknown) {
  return evaluate(manifest.result, { response });
}

/** The asynchronous image adapter uses these same routes on the client and relay. */
export const IMAGINEART_IMAGE = imagineArt;
export const imagineArtId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);

export function imagineArtRoute(method: string, path: string) {
  if (method === 'POST') return path === imagineArt.create || path === imagineArt.upload;
  const id = path.split('/').at(-2);
  return (
    method === 'GET' &&
    imagineArtId(id) &&
    [imagineArt.poll, imagineArt.uploadPoll].some(route => route.replace('{id}', id) === path)
  );
}
