import { expect, test } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { filmLinks, filmPosition, removeShot } from './film-node';

const card = (id: string) => ({ id, x: 0, y: 0, name: id, src: '', kind: 'video' }) as Card;
const shots = [
  { id: 's1', cardId: 'b', duration: 5 },
  { id: 's2', cardId: 'a', duration: 5 },
];

test('a new film sits below the canvas summary and clear of the tools without pinning it', () => {
  const project = initialState();
  const { camera } = project;
  const film = filmPosition(project);
  expect(camera.y + film.y * camera.zoom).toBeGreaterThanOrEqual(60);
  expect(camera.x + film.x * camera.zoom).toBeGreaterThanOrEqual(70);
  expect(serializeProject(project).film).toBeUndefined();
});

test('an empty project keeps its previously saved view and film placement', () => {
  const camera = { x: 70, y: 20, zoom: 0.8 };
  const film = { x: -15, y: 33 };
  const project = restoreProject(serializeProject({ ...initialState(), camera, film }));
  expect(project.camera).toEqual(camera);
  expect(filmPosition(project)).toEqual(film);
});

test('film lines follow the film order, so reordering the list renumbers them', () => {
  expect(filmLinks(shots, [card('a'), card('b')]).map(link => [link.from, link.label])).toEqual([
    ['b', '镜头 1'],
    ['a', '镜头 2'],
  ]);
});

test('deleting a film line takes that shot out; other lines are left alone', () => {
  const draft = { sequence: [...shots] } as ProjectState;
  expect(removeShot(draft, 'film:s1')).toBe(true);
  expect(draft.sequence.map(shot => shot.id)).toEqual(['s2']);
  expect(removeShot(draft, 'a>b:reference')).toBe(false);
});

test('where the film card was put is saved and restored', () => {
  const project = restoreProject({
    version: 1,
    title: 't',
    camera: { x: 0, y: 0, zoom: 1 },
    selected: null,
    cards: [{ ...card('a'), mediaId: 'm' }],
    sequence: [],
    film: { x: 900, y: 40 },
  });
  expect(serializeProject(project).film).toEqual({ x: 900, y: 40 });
});
