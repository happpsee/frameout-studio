import { expect, it } from 'vitest';
import { JIANYING_DRAFT_ROOT } from '@frameout/shared';
import { draftContent, type DraftMedia } from './jianying-json';

type Range = { start: number; duration: number };
type Segment = {
  material_id: string;
  extra_material_refs: string[];
  target_timerange: Range;
  source_timerange: Range | null;
};
/** The draft as 剪映 reads it: plain JSON. */
type Draft = {
  tracks: { type: string; segments: Segment[] }[];
  materials: Record<string, { id: string; path?: string; content?: string }[]>;
  duration: number;
};

it('lays the film out as 剪映 tracks whose every reference resolves', () => {
  const clip: DraftMedia = {
    file: 'media/0001.mp4',
    kind: 'video',
    duration: 5,
    width: 1280,
    height: 720,
  };
  const voice: DraftMedia = {
    file: 'media/0002.wav',
    kind: 'audio',
    duration: 2,
    width: 0,
    height: 0,
  };
  const draft: Draft = JSON.parse(
    JSON.stringify(
      draftContent({
        width: 1920,
        height: 1080,
        shots: [
          { media: clip, at: 0, from: 1, length: 3, volume: 1 },
          // Longer than what is left of the clip: cut at the clip's end.
          { media: clip, at: 3, from: 3, length: 4, volume: 0 },
        ],
        sounds: [
          {
            media: voice,
            at: 1,
            from: 0,
            length: 2,
            volume: 0.8,
            fadeIn: 0.2,
            fadeOut: 0,
            music: false,
          },
        ],
        subtitles: [{ text: '他们来了', at: 1, length: 2 }],
      }),
    ),
  );
  expect(draft.tracks.map(track => track.type)).toEqual(['video', 'audio', 'text']);
  const [picture, sound, text] = draft.tracks;
  expect(picture.segments.map(s => [s.target_timerange, s.source_timerange])).toEqual([
    [
      { start: 0, duration: 3e6 },
      { start: 1e6, duration: 3e6 },
    ],
    [
      { start: 3e6, duration: 2e6 },
      { start: 3e6, duration: 2e6 },
    ],
  ]);
  // One clip used twice is one material, at the folder the desktop app fills in.
  expect(draft.materials.videos).toHaveLength(1);
  expect(draft.materials.videos[0]).toMatchObject({
    path: `${JIANYING_DRAFT_ROOT}/media/0001.mp4`,
  });
  expect(sound.segments[0]).toMatchObject({ volume: 0.8, target_timerange: { start: 1e6 } });
  expect(text.segments[0]).toMatchObject({ target_timerange: { start: 1e6, duration: 2e6 } });
  expect(JSON.parse(draft.materials.texts[0].content!).text).toBe('他们来了');
  const ids = new Set(
    Object.values(draft.materials)
      .flat()
      .map(m => (m as { id: string }).id),
  );
  for (const track of draft.tracks)
    for (const segment of track.segments as {
      material_id: string;
      extra_material_refs: string[];
    }[])
      for (const id of [segment.material_id, ...segment.extra_material_refs])
        expect(ids).toContain(id);
  expect(draft.duration).toBe(5e6);
});
