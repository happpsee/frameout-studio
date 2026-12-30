// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../project/useWorkspace';
import { useGeneration } from './useGeneration';
import { useWorkflow } from './useWorkflow';
import { createClient } from '@frameout/shared';
import { defaults } from '../../shell/settings/preferences';
import { failedImage } from './failed-image';
import { draftCard } from '../canvas/card-links';

vi.mock('@frameout/shared', async original => ({
  ...(await original<typeof import('@frameout/shared')>()),
  createClient: vi.fn(),
}));
const client = { generateImage: vi.fn(), submitVideo: vi.fn(), getVideo: vi.fn() };
const config = { ...defaults('ark'), key: 'fixture-key-never-persist' };

function harness() {
  return renderHook(() => {
    const workspace = useWorkspace('test');
    const generation = useGeneration({
      getProject: () => workspace.projectRef.current,
      update: workspace.update,
      toast: vi.fn(),
    });
    const workflow = useWorkflow({ ...workspace, generation, toast: vi.fn(), enabled: true });
    return { workspace, generation, workflow };
  });
}
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(createClient).mockReturnValue(client as unknown as ReturnType<typeof createClient>);
  client.generateImage.mockImplementation(async ({ prompt }) => {
    if (prompt.startsWith('坏')) throw new Error('内容被供应商的安全审核拒绝');
    return {
      src: `https://media.example/${encodeURIComponent(prompt)}.png`,
      provider: 'ark',
      model: 'image-model',
    };
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('a shot plan with a failed image', () => {
  it('keeps a storyboard cut attached while a retry awaits approval and after it completes', async () => {
    const hook = harness();
    const frame = draftCard('', { x: 2, y: 5 });
    act(() => {
      hook.result.current.generation.setConfig(config);
      hook.result.current.workspace.update(draft => {
        draft.cards.push(frame);
        draft.sequence.push({ id: 'cut', cardId: frame.id, duration: 2 });
      });
    });
    act(() =>
      hook.result.current.workflow.plan('坏镜头', false, undefined, [
        { duration: 2, replace: frame.id },
      ]),
    );
    const project = () => hook.result.current.workspace.project;
    const step = () => project().workflow!.steps[0];
    await act(async () => hook.result.current.workflow.start());
    await waitFor(() => expect(step().status).toBe('failed'));
    act(() => hook.result.current.workflow.retry(step().id));
    expect(project().cards.some(card => card.id === project().sequence[0].cardId)).toBe(true);
    expect(client.generateImage).toHaveBeenCalledTimes(1);
    client.generateImage.mockResolvedValueOnce({
      src: 'https://media.example/retry.png',
      provider: 'ark',
      model: 'model',
    });
    await act(async () => hook.result.current.workflow.start());
    await waitFor(() => expect(step().status).toBe('succeeded'));
    expect(project().sequence[0].cardId).toBe(step().outputCardId);
    expect(project().cards).toHaveLength(1);
    expect(client.generateImage).toHaveBeenCalledTimes(2);
  });

  it('keeps the failed card, shows its reason on the step, and replaces it on retry', async () => {
    const hook = harness();
    act(() => hook.result.current.generation.setConfig(config));
    act(() => hook.result.current.workflow.plan('坏镜头\n好镜头', false));
    await act(async () => hook.result.current.workflow.start());
    const steps = () => hook.result.current.workspace.project.workflow!.steps;
    await waitFor(() => expect(steps()[0].status).toBe('failed'));
    expect(hook.result.current.workspace.project.workflow?.status).toBe('paused');
    expect(steps()[0]).toMatchObject({ status: 'failed', error: '内容被供应商的安全审核拒绝' });
    const failed = hook.result.current.workspace.project.cards.find(
      card => card.id === steps()[0].outputCardId,
    );
    expect(failedImage(failed)).toBe(true);

    client.generateImage.mockResolvedValue({
      src: 'https://media.example/again.png',
      provider: 'ark',
      model: 'image-model',
    });
    act(() => hook.result.current.workflow.retry(steps()[0].id));
    expect(hook.result.current.workspace.project.cards.some(card => card.id === failed!.id)).toBe(
      false,
    );
    await act(async () => hook.result.current.workflow.start());
    await waitFor(() =>
      expect(hook.result.current.workspace.project.workflow?.status).toBe('completed'),
    );
    const cards = hook.result.current.workspace.project.cards;
    expect(cards).toHaveLength(2);
    expect(cards.some(card => failedImage(card))).toBe(false);
  });
});
