import { readDirections, type Directions } from '../storyboard/shot-directions';
import { randomId } from '../project/random-id';

export interface BoardShot extends Directions {
  id: string;
  action: string;
  ambience: string;
  speaker: string;
  dialogue: string;
  seconds: number;
  productId: string;
}
export interface Episode {
  id: string;
  title: string;
  shots: BoardShot[];
}
export interface Script {
  source: string;
  target: number;
  episodes: Episode[];
}
export interface Product {
  id: string;
  name: string;
  description: string;
  imageId: string;
}
export interface Production {
  script: Script;
  brief: string;
  adSeconds: number;
  products: Product[];
}
export type ScriptVersion = { id: string; name: string; time: number; script: Script };

export const blankBook = (): Production => ({
  script: { source: '', target: 60, episodes: [] },
  brief: '',
  adSeconds: 30,
  products: [],
});
export const blankShot = (): BoardShot => ({
  id: randomId(),
  action: '',
  ...readDirections({}),
  ambience: '',
  speaker: '',
  dialogue: '',
  seconds: 5,
  productId: '',
});
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const number = (v: unknown, fallback: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(max, Math.max(1, Math.round(v)))
    : fallback;

function entries<T extends { id: string }>(items: unknown, clean: (raw: T) => T): T[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  return items.flatMap(raw => {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) return [];
    seen.add(raw.id);
    return [clean(raw)];
  });
}
export function cleanScript(raw: Partial<Script>): Script {
  return {
    source: str(raw.source),
    target: number(raw.target, 60, 3600),
    episodes: entries<Episode>(raw.episodes, ep => ({
      id: ep.id,
      title: str(ep.title),
      shots: entries<BoardShot>(ep.shots, s => ({
        id: s.id,
        action: str(s.action),
        ...readDirections(s),
        // Preserve the original free-form fields of older projects without truncation.
        framing: str(s.framing),
        motion: str(s.motion),
        lighting: str(s.lighting),
        ambience: str(s.ambience),
        speaker: str(s.speaker),
        dialogue: str(s.dialogue),
        seconds: number(s.seconds, 5, 30),
        productId: str(s.productId),
      })),
    })),
  };
}
export function cleanProduction(raw?: Production): Production | undefined {
  if (!raw?.script || typeof raw.script !== 'object') return;
  return {
    script: cleanScript(raw.script),
    brief: str(raw.brief),
    adSeconds: number(raw.adSeconds, 30, 3600),
    products: entries<Product>(raw.products, p => ({
      id: p.id,
      name: str(p.name),
      description: str(p.description),
      imageId: str(p.imageId),
    })),
  };
}
export function cleanVersions(raw?: ScriptVersion[]) {
  if (!Array.isArray(raw)) return [];
  return entries<ScriptVersion>(
    raw.slice(-8).filter(v => v?.script && typeof v.script === 'object'),
    v => ({
      id: v.id,
      name: str(v.name),
      time: Number.isFinite(v.time) ? v.time : 0,
      script: cleanScript(v.script),
    }),
  );
}
export function saveScriptVersion(versions: ScriptVersion[], name: string, script: Script) {
  return [
    ...versions.slice(-7),
    { id: randomId(), name, time: Date.now(), script: cleanScript(script) },
  ];
}
