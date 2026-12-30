import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { initialState } from '../project/project';
import { scriptNotes } from './notes';
import { useNotes } from './useNotes';

afterEach(cleanup);

it('refuses an oversized paste without overwriting the previous text or consuming an undo step', () => {
  const project = { ...initialState(), notes: scriptNotes('标题', '原脚本') };
  const note = project.notes[0];
  const toast = vi.fn();
  const update = vi.fn((recipe: (draft: typeof project) => void) => recipe(project));
  const { result } = renderHook(() =>
    useNotes({
      projectRef: { current: project },
      viewportRef: { current: null },
      update,
      toast,
      clearCards: vi.fn(),
      workflow: {} as Parameters<typeof useNotes>[0]['workflow'],
    }),
  );
  expect(result.current.change(note.id, { text: '字'.repeat(8001) })).toBe(false);
  expect(toast).toHaveBeenCalledWith(expect.stringMatching(/8000/));
  expect(update).not.toHaveBeenCalled();
  expect(note.text).toBe('原脚本');
  const valid = '字'.repeat(8000);
  result.current.change(note.id, { text: valid });
  expect(note.text).toBe(valid);
  expect(update).toHaveBeenCalledWith(expect.any(Function), true);
});
