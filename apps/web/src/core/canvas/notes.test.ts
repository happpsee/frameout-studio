import { describe, expect, it } from 'vitest';
import type { Card, Note } from '../../types';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { NOTE_LIMIT, NOTE_TEXT_MAX, restoreNotes, scriptNotes } from './notes';

const note = (value: Partial<Note> = {}): Note => ({
  id: 'n1',
  x: 0,
  y: 0,
  kind: 'script',
  title: '脚本 1',
  text: '',
  ...value,
});
const card = (value: Partial<Card>): Card => ({
  id: 'c1',
  x: 0,
  y: 0,
  name: '画面',
  kind: 'image',
  src: 'https://example.com/a.png',
  ...value,
});

describe('notes', () => {
  it('survives a save and reload with the script link on cards', () => {
    const saved = serializeProject({
      version: 1,
      title: '项目',
      camera: { x: 0, y: 0, zoom: 1 },
      selected: null,
      sequence: [],
      cards: [card({ noteId: 'n1' })],
      notes: [note({ text: '镜头一' })],
    });
    const restored = restoreProject(JSON.parse(JSON.stringify(saved)));
    expect(restored.notes).toEqual([note({ text: '镜头一' })]);
    expect(restored.cards[0].noteId).toBe('n1');
  });
});

describe('script note capacity', () => {
  it('preserves a long line including a non-BMP character across save and reopen', () => {
    const line = '字'.repeat(NOTE_TEXT_MAX - 1) + '🎬' + '末尾';
    const notes = scriptNotes('剧本', line);
    expect(notes.map(item => item.text.length)).toEqual([NOTE_TEXT_MAX - 1, 4]);
    expect(notes[1].text).toBe('🎬末尾');
    const reopened = restoreProject(serializeProject({ ...initialState(), notes }));
    expect(reopened.notes?.map(item => item.text).join('')).toBe(line);
  });

  it('keeps whole lines together, fits exactly 40 cards and refuses a 41st', () => {
    const paragraph = '字'.repeat(NOTE_TEXT_MAX / 2);
    const text = Array(NOTE_LIMIT).fill(paragraph).join('\n');
    const notes = scriptNotes('标题', text);
    const reopened = restoreProject(serializeProject({ ...initialState(), notes }));
    expect(reopened.notes).toHaveLength(NOTE_LIMIT);
    expect(reopened.notes?.map(item => item.text).join('\n')).toBe(text);
    expect(() => scriptNotes('标题', text + '\n' + paragraph)).toThrow(/40/);
  });

  it('still bounds and sanitizes untrusted older notes', () => {
    const oversized = note({ title: '题'.repeat(41), text: '字'.repeat(8001) });
    const notes = restoreNotes([
      null,
      oversized,
      oversized,
      ...Array.from({ length: 45 }, (_, index) => note({ id: String(index) })),
    ]);
    expect(notes).toHaveLength(40);
    expect(notes[0].text).toHaveLength(8000);
    expect(notes[0].title).toHaveLength(40);
    expect(notes[1].id).toBe('0');
  });
});
