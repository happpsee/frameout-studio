import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectState, UpdateProject } from '../../types';
import { initialState, preferenceOnly, restoreProject, serializeProject } from '../project/project';
import AssistantPanel from './AssistantPanel';

afterEach(cleanup);

it('retains oversized scripts for correction and counts existing text cards at insertion', () => {
  const current: ProjectState = initialState();
  const update: UpdateProject = recipe => recipe(current);
  render(
    <AssistantPanel
      project={current}
      update={update}
      config={{ ...preferenceOnly({}), key: '' }}
      model=""
      storyboard={{ reading: null, run: vi.fn(), dialog: null }}
      bar={null}
      importFiles={vi.fn()}
      place={() => ({ x: 20, y: 40 })}
      toast={vi.fn()}
      onExport={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  // Another edit has consumed 39 slots since the assistant opened.
  current.notes = Array.from({ length: 39 }, (_, i) => ({
    id: String(i),
    x: 0,
    y: 0,
    kind: 'text',
    title: '文本',
    text: '已有内容',
  }));
  const text = screen.getByLabelText<HTMLTextAreaElement>('剧本或小说');
  const submit = () => fireEvent.click(screen.getByRole('button', { name: /放进画布/ }));
  const oversized = '字'.repeat(4000) + '\n' + '字'.repeat(4000);
  fireEvent.change(text, { target: { value: oversized } });
  submit();
  expect(current.notes).toHaveLength(39);
  expect(screen.getByRole('alert').textContent).toMatch(/40.*1/);
  expect(text.value).toBe(oversized);
  const exact = '字'.repeat(8000);
  fireEvent.change(text, { target: { value: exact } });
  submit();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(text.value).toBe('');
  const reopened = restoreProject(serializeProject(current));
  expect(reopened.notes).toHaveLength(40);
  expect(reopened.notes?.at(-1)).toMatchObject({ x: 20, y: 40, kind: 'script', text: exact });
});
