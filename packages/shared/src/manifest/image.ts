import { evaluate, type Json } from './expression.ts';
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
