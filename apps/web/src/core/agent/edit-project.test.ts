import { expect, test } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { applyOperations, projectVersion } from './edit-project';
import { restoreProject, serializeProject } from '../project/project';

const card = (id: string, kind: Card['kind'] = 'video') =>
  ({ id, x: 0, y: 0, name: id, src: '', kind, mediaId: id, duration: 6 }) as Card;
const project = (): ProjectState =>
  ({
    version: 1,
    title: 't',
    camera: { x: 0, y: 0, zoom: 1 },
    selected: null,
    cards: [card('a'), card('b'), card('ref', 'image')],
    sequence: [],
  }) as ProjectState;

test('a batch either all applies, or leaves the project untouched and names the failing step', () => {
  const before = project();
  expect(() =>
    applyOperations(before, [
      { op: 'set_film', shots: [{ cardId: 'a' }, { cardId: 'b' }] },
      { op: 'link', from: 'ref', to: 'missing' },
    ]),
  ).toThrow('第 2 个操作（link）');
  expect(before.sequence).toEqual([]);

  const { draft, results } = applyOperations(before, [
    { op: 'set_film', shots: [{ cardId: 'a' }, { cardId: 'b', seconds: 4 }] },
    { op: 'add_sound', cardId: 'a', from: 1, length: 2, at: 8, mode: 'replace' },
  ]);
  expect(draft.sequence.map(shot => [shot.cardId, shot.duration])).toEqual([
    ['a', 6],
    ['b', 4],
  ]);
  expect(results[1]).toMatchObject({ op: 'add_sound', soundId: expect.any(String) });
  expect(before.sequence).toEqual([]);
});

test('the version changes with the content, not with the camera', () => {
  const a = project();
  const moved = { ...a, camera: { x: 100, y: 0, zoom: 2 } };
  expect(projectVersion(moved)).toBe(projectVersion(a));
  const { draft } = applyOperations(a, [{ op: 'rename_card', cardId: 'a', name: '耄耋' }]);
  expect(projectVersion(draft)).not.toBe(projectVersion(a));
});

test('background music set by an agent is part of the edit, and can be taken away', () => {
  const project = {
    version: 1,
    title: 't',
    camera: { x: 0, y: 0, zoom: 1 },
    selected: null,
    cards: [{ id: 'm', x: 0, y: 0, name: 'm', src: 'blob:m', kind: 'audio', duration: 20 }],
    sequence: [],
  } as unknown as ProjectState;
  const { draft } = applyOperations(project, [{ op: 'set_music', cardId: 'm', align: 'end' }]);
  expect(draft.music).toMatchObject({ cardId: 'm', volume: 0.3, fadeOut: 1, align: 'end' });
  expect(applyOperations(draft, [{ op: 'remove_music' }]).draft.music).toBeUndefined();
});

test.each(['add_note', 'update_note'])(
  'rejects oversized %s fields without applying earlier operations',
  op => {
    const before = applyOperations(project(), [{ op: 'add_note', text: '原文' }]).draft;
    const noteId = before.notes![0].id;
    for (const [field, limit] of [
      ['text', 8000],
      ['title', 40],
    ] as const) {
      expect(() =>
        applyOperations(before, [
          { op: 'rename_card', cardId: 'a', name: '不应应用' },
          { op, noteId, [field]: '字'.repeat(limit + 1) },
        ]),
      ).toThrow(
        expect.objectContaining({
          code: 'INVALID_OPERATION',
          message: expect.stringMatching(new RegExp('第 2 个操作.*' + limit)),
        }),
      );
    }
    expect(before.cards[0].name).toBe('a');
    expect(before.notes![0].text).toBe('原文');
  },
);

test('counts all note types across an edit batch and allows replacing one at capacity', () => {
  const full = applyOperations(project(), Array(40).fill({ op: 'add_note', text: '笔记' })).draft;
  const add = { op: 'add_note', kind: 'script', title: '题'.repeat(40), text: '字'.repeat(8000) };
  expect(() => applyOperations(full, [add])).toThrow(/40/);
  const { draft } = applyOperations(full, [{ op: 'delete_note', noteId: full.notes![0].id }, add]);
  const saved = restoreProject(serializeProject(draft));
  expect(saved.notes).toHaveLength(40);
  expect(saved.notes?.at(-1)).toMatchObject({ title: add.title, text: add.text });
});
