import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Card } from '../../types';
import { initialState } from '../project/project';
import { editPackage, editXml } from './edit-delivery';
import { filmPlan } from './film-plan';
import { addTranscript, pcmWav, placeNarration, speechTargets } from './speech-media';
import { fromSrt, toSrt } from './srt';
import { placedSubtitles, restoreSubtitles } from './subtitles';

const media = (id: string, kind: Card['kind'], duration: number): Card => ({
  id,
  kind,
  duration,
  name: id + ' <&>',
  x: 0,
  y: 0,
  src: '/assets/original/' + id,
});
function example() {
  const project = initialState();
  project.cards = [media('video', 'video', 12), media('dialogue', 'audio', 5)];
  project.sequence = [
    { id: 'first', cardId: 'video', from: 5, duration: 2 },
    { id: 'second', cardId: 'video', from: 1, duration: 4, volume: 0.5 },
  ];
  project.sounds = [
    { id: 'sound', cardId: 'dialogue', from: 1, length: 2, at: 1, mode: 'replace', volume: 0.5 },
  ];
  return project;
}
beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(() => vi.unstubAllGlobals());

test('round trips multiline and sub-frame SRT cues, clipping to the actual film end', () => {
  const text = '\uFEFF7\r\n00:00:05,020 --> 00:00:05,041\r\n' + 'A'.repeat(210) + '\r\n第二行';
  const project = example();
  project.subtitles = restoreSubtitles(fromSrt(text).map(c => ({ ...c, id: 'cue' })));
  const result = fromSrt(toSrt(placedSubtitles(project)));
  expect(result).toEqual(fromSrt(text));
  expect(toSrt(result, 5.03)).toContain('00:00:05,020 --> 00:00:05,030');
  expect(toSrt(result, 5)).toBe('');
  expect(() => fromSrt(text + '\n\n2\n00:03:77,000 --> 00:03:78,000\ninvalid')).toThrow('第 2 段');
});

test('aligns recognized cues to the current edit and the trimmed source, rejecting a changed cut', () => {
  const project = example();
  const target = speechTargets(project).find(t => t.shotId === 'second')!;
  const cue = { at: 3.75, length: 1, text: '尾句' };
  addTranscript(project, target, [cue, { ...cue, at: 4 }]);
  expect(project.subtitles).toMatchObject([
    { at: 5.75, length: 0.25, follow: { shotId: 'second', time: 4.75 } },
  ]);
  project.sequence.reverse();
  expect(placedSubtitles(project)[0].at).toBe(3.75);
  project.sequence[0].from = 0;
  expect(() => addTranscript(project, target, [cue])).toThrow('原片段已修改');
});

test('re-recording replaces just that shot’s narration and retains the original source', () => {
  const project = example();
  project.cards.push(media('take1', 'audio', 10), media('take2', 'audio', 0.5));
  placeNarration(project, 'take1', 10, 'second');
  placeNarration(project, 'take2', 0.5, 'second');
  expect(project.sounds?.map(c => c.cardId)).toEqual(['dialogue', 'take2']);
  expect(project.sounds?.[1]).toMatchObject({
    length: 0.5,
    from: 0,
    at: 2,
    follow: { shotId: 'second', time: 1 },
  });
  expect(project.cards.some(c => c.id === 'take1')).toBe(true);
});

test('encodes signed mono 16 kHz PCM including clipped amplitudes for Whisper', () => {
  const buf = pcmWav(Float32Array.of(-2, -1, 0, 0.5, 2));
  const view = new DataView(buf);
  expect(view.getUint32(24, true)).toBe(16000);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(40, true)).toBe(10);
  expect(Array.from({ length: 5 }, (_, i) => view.getInt16(44 + i * 2, true))).toEqual([
    -32768, -32768, 0, 16384, 32767,
  ]);
});

test('writes an editable MLT profile, gaps, actual trims, original sound cuts and overlapping lanes', () => {
  const project = example();
  project.sounds!.push({ ...project.sounds![0], id: 'second-overlay', at: 2, mode: 'mix' });
  const xml = editXml(
    filmPlan(project),
    new Map([
      ['video', 'media/0001.mp4'],
      ['dialogue', 'media/0002.wav'],
    ]),
    { width: 1080, height: 1920 },
  );
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  expect(doc.querySelector('profile')?.getAttribute('width')).toBe('1080');
  expect(doc.querySelector('tractor')?.getAttribute('out')).toBe('179');
  const entries = (lane: string) =>
    Array.from(doc.querySelectorAll('#' + lane + ' entry')).map(e => [
      e.getAttribute('in'),
      e.getAttribute('out'),
    ]);
  expect(entries('track0')).toEqual([
    ['150', '209'],
    ['30', '149'],
  ]);
  expect(entries('track1')).toEqual([
    ['150', '179'],
    ['60', '149'],
  ]);
  expect(doc.querySelector('#track1 blank')?.getAttribute('length')).toBe('60');
  expect(entries('track2')).toEqual([['30', '89']]);
  expect(entries('track3')).toEqual([['30', '89']]);
  expect(doc.querySelectorAll('tractor transition').length).toBe(3);
  expect(xml).toContain('video &lt;&amp;&gt;');
  expect(xml).not.toContain('/assets/original/');
});

test('packages each used media once with its project and real SRT timeline', async () => {
  const project = example();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (url: string) =>
        new Response('source ' + url, {
          headers: { 'Content-Type': url.includes('video') ? 'video/mp4' : 'audio/wav' },
        }),
    ),
  );
  project.subtitles = [{ id: 'caption', at: 0.032, length: 1.101, text: '你好' }];
  const zip = new DataView(await (await editPackage(project)).arrayBuffer());
  const names = [];
  let offset = 0;
  while (zip.getUint32(offset, true) === 0x04034b50) {
    const n = zip.getUint16(offset + 26, true);
    const bytes = zip.getUint32(offset + 22, true);
    const name = new TextDecoder().decode(new Uint8Array(zip.buffer, offset + 30, n));
    const data = new TextDecoder().decode(new Uint8Array(zip.buffer, offset + 30 + n, bytes));
    if (name === 'subtitles.srt') expect(data).toContain('00:00:00,032 --> 00:00:01,133');
    if (name === 'media/0001.mp4') expect(data).toBe('source /assets/original/video');
    names.push(name);
    offset += 30 + n + bytes;
  }
  expect(names).toEqual([
    'media/0001.mp4',
    'media/0002.wav',
    'edit.mlt',
    'subtitles.srt',
    'HANDOFF.txt',
  ]);
  expect(zip.getUint32(offset, true)).toBe(0x02014b50);
  expect(zip.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50);
  expect(zip.getUint32(zip.byteLength - 6, true)).toBe(offset);
  project.cards[0].missingMedia = true;
  await expect(editPackage(project)).rejects.toThrow('缺失素材');
});
