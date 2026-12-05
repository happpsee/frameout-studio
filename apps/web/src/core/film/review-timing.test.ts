// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { reviewPage } from './ReviewPackage';
import { editXml } from './edit-delivery';
import { cutFrames } from './export-geometry';
import type { PlannedShot } from './film-plan';
const shot: PlannedShot = {
  duration: 1.25,
  volume: 1,
  from: 0,
  fadeIn: 0,
  fadeOut: 0,
  card: { id: 'a', name: 'a', src: 'photo.webp', kind: 'image', x: 0, y: 0 },
};
const makeShots = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ ...shot, shotId: 's' + i }));
test('the editable timeline and review player use the same 60 fractional cuts as the movie and its audio', () => {
  const shots = makeShots(60);
  const cuts = cutFrames(shots, 30);
  const xml = editXml(
    { shots, sounds: [], subtitles: [], skipped: 0 },
    new Map([['a', 'media/a.webp']]),
    { width: 1280, height: 720 },
  );
  const mlt = new DOMParser().parseFromString(xml, 'application/xml');
  expect(mlt.querySelector('tractor')?.getAttribute('out')).toBe('2249');
  expect(
    Array.from(mlt.querySelectorAll('#track0 entry'), el => Number(el.getAttribute('out')) + 1),
  ).toEqual(cuts.map(c => c.end - c.start));
  const page = new DOMParser().parseFromString(reviewPage('timing', shots), 'text/html');
  expect(Array.from(page.querySelectorAll('option'), option => Number(option.dataset.at))).toEqual(
    cuts.map(c => c.start / 30),
  );
});
test('scrubbing while paused selects the viewed shot; an unsubmitted note keeps its shot while scrubbing', async () => {
  const html = new DOMParser().parseFromString(reviewPage('Cuts', makeShots(3)), 'text/html');
  document.body.replaceChildren(...html.body.children);
  await vi.importActual('./review-player.js');
  const player = document.querySelector('video')!;
  const note = document.querySelector('textarea')!;
  const select = document.querySelector('select')!;
  expect(player.paused).toBe(true);
  player.currentTime = 1.5;
  player.dispatchEvent(new Event('seeked'));
  expect(select.value).toBe('s1');
  note.value = 'fix this cut';
  note.dispatchEvent(new Event('input'));
  player.currentTime = 3;
  player.dispatchEvent(new Event('timeupdate'));
  expect(select.value).toBe('s1');
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(document.querySelector('li')?.textContent).toMatch(/镜头 2.*fix this cut/);
  expect(select.value).toBe('s2');
  expect(select.disabled).toBe(false);
});
