// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { initialState } from '../project/project';
import { defaults } from '../../shell/settings/preferences';
import type { Card } from '../../types';
import type { useWorkflow } from './useWorkflow';
import WorkflowTemplateLibrary from './WorkflowTemplateLibrary';
import { loadTemplates } from './workflow-templates';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('saves the canvas selection, opens the library in another project, then requires rebinding and preview before generation', async () => {
  const user = userEvent.setup();
  const config = defaults('ark');
  const input: Card = {
    id: 'first',
    name: '旧角色',
    kind: 'image',
    x: 0,
    y: 0,
    src: 'https://media.example/reference.png',
  };
  const result: Card = {
    ...input,
    id: 'out',
    name: '定妆',
    prompt: '穿红衣',
    provider: 'ark',
    referenceIds: ['first'],
  };
  const prepareTemplate = vi.fn();
  const start = vi.fn();
  const workflow = {
    config,
    prepareTemplate,
    start,
    dropTemplate: { current: null },
  } as unknown as ReturnType<typeof useWorkflow>;
  const first = render(
    <WorkflowTemplateLibrary
      project={{ ...initialState(), cards: [input, result] }}
      selectedCardIds={['out']}
      workflow={workflow}
      busy={false}
    />,
  );
  await user.click(screen.getByText('工作流模板'));
  await user.type(screen.getByLabelText('将画布选区保存为模板'), '定妆模板');
  await user.click(screen.getByRole('button', { name: '保存选区' }));
  expect(await screen.findByText(/模板已保存/)).toBeTruthy();
  expect(prepareTemplate).not.toHaveBeenCalled();
  first.unmount();
  render(
    <WorkflowTemplateLibrary
      project={{ ...initialState(), cards: [{ ...input, id: 'replacement', name: '新演员' }] }}
      selectedCardIds={[]}
      workflow={workflow}
      busy={false}
    />,
  );
  await user.click(screen.getByText('工作流模板'));
  const item = await screen.findByRole('option', { name: '定妆模板' });
  await user.selectOptions(screen.getByLabelText('本机模板'), item);
  const slot = screen.getByRole('combobox', { name: /旧角色/ });
  await user.selectOptions(slot, 'replacement');
  fireEvent.change(screen.getByLabelText(/步骤 1/), { target: { value: '穿蓝衣' } });
  await user.click(screen.getByRole('button', { name: '预览模板计划' }));
  const template = loadTemplates()[0];
  expect(prepareTemplate).toHaveBeenCalledWith(
    template,
    { [template.slots[0].id]: 'replacement' },
    { [template.steps[0].id]: '穿蓝衣' },
  );
  const grip = screen.getByRole('button', { name: /拖到画布/ });
  const transfer = { setData: vi.fn() };
  fireEvent.dragStart(grip, { dataTransfer: transfer });
  expect(transfer.setData).toHaveBeenCalledWith('application/x-frameout-workflow', template.id);
  const point = { x: 210, y: 450 };
  await user.click(grip);
  act(() => workflow.dropTemplate.current?.(template.id, point));
  fireEvent.dragEnd(grip);
  expect(screen.getByText(/预估总价/)).toBeTruthy();
  expect(screen.getByText('ark · 图片 · 自有密钥')).toBeTruthy();
  expect(workflow.dropTemplate.current).toBeNull();
  await user.click(screen.getByRole('button', { name: '预览模板计划' }));
  expect(prepareTemplate).toHaveBeenLastCalledWith(
    template,
    { [template.slots[0].id]: 'replacement' },
    { [template.steps[0].id]: '穿蓝衣' },
    point,
  );
  expect(start).not.toHaveBeenCalled();
});
