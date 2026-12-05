import type { Card } from '../../types';

export const CRITIQUE_QUESTION =
  '请点评所选画面的构图、色彩、光线和视线方向，标出需要修改的区域，并给出局部修改提示词。';
const regionFormat =
  'For this visual critique return one JSON object with a short "summary" and up to 6 "regions". Each region has "image" (the attached image number starting at 1), "x", "y", "width", "height" (percent of the visible image, origin top left), an actionable "issue" and a copyable local edit "prompt". Use the question language. Return an empty regions list if there is no grounded local issue.';
export const critiqueRequest = (question: string) => question + '\n\n' + regionFormat;

export interface CritiqueRegion {
  cardId: string;
  mediaId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  issue: string;
  prompt: string;
}
function readRegion(obj: unknown): CritiqueRegion | undefined {
  if (!obj || typeof obj !== 'object') return;
  const r = obj as CritiqueRegion;
  if (
    typeof r.cardId !== 'string' ||
    !r.cardId ||
    typeof r.issue !== 'string' ||
    !r.issue.trim() ||
    typeof r.prompt !== 'string' ||
    !r.prompt.trim() ||
    ![r.x, r.y, r.width, r.height].every(Number.isFinite) ||
    r.x < 0 ||
    r.y < 0 ||
    r.width <= 0 ||
    r.height <= 0 ||
    r.x + r.width > 100 ||
    r.y + r.height > 100
  )
    return;
  return {
    cardId: r.cardId,
    ...(typeof r.mediaId === 'string' && r.mediaId && { mediaId: r.mediaId }),
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    issue: r.issue.trim().slice(0, 1000),
    prompt: r.prompt.trim().slice(0, 2500),
  };
}

export function readRegions(value: unknown) {
  return Array.isArray(value)
    ? value
        .slice(0, 6)
        .map(readRegion)
        .filter((r): r is CritiqueRegion => !!r)
    : [];
}

export function parseCritique(
  text: string,
  images: Card[],
): { answer: string; regions?: CritiqueRegion[] } {
  try {
    const json = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
    if (typeof json?.summary !== 'string' || !json.summary.trim() || !Array.isArray(json.regions))
      return { answer: text };
    const regions = readRegions(
      json.regions.map((value: Record<string, unknown>) => {
        const index = value?.image;
        const card =
          typeof index === 'number' && Number.isInteger(index) ? images[index - 1] : undefined;
        if (!card) return;
        return { ...value, cardId: card.id, mediaId: card.mediaId };
      }),
    );
    return { answer: json.summary.trim(), ...(regions.length && { regions }) };
  } catch {
    return { answer: text };
  }
}

export function critiqueText(summary: string, regions?: CritiqueRegion[]) {
  return [
    summary,
    ...(regions ?? []).map((r, i) => i + 1 + '. ' + r.issue + '\n修改提示词：' + r.prompt),
  ].join('\n\n');
}
