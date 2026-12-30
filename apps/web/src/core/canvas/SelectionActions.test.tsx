import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import { CanvasCard } from './CanvasCard';
import SelectionActions from './SelectionActions';
import { preferenceOnly } from '../project/project';
import { defaults } from '../../shell/settings/preferences';
import type { Card } from '../../types';
import type { Regeneration } from '../generation/regenerate';

afterEach(() => {
  cleanup();
  setLocale('zh-CN');
});

const image: Card = {
  id: 'img',
  x: 0,
  y: 0,
  name: '灯塔',
  src: 'https://media.example/a.png',
  kind: 'image',
  provider: 'ark',
  prompt: '海边的灯塔',
};
function renderBar(card: Card, regeneration: Regeneration | null, busy = false) {
  const handlers = {
    onRegenerate: vi.fn(),
    onResume: vi.fn(),
    onAddSound: vi.fn(),
    onTrim: vi.fn(),
    onExtractAudio: vi.fn(),
  };
  render(
    <SelectionActions
      card={card}
      outside={false}
      style={{}}
      barRef={createRef()}
      busy={busy}
      isReference={false}
      regeneration={regeneration}
      onGenerateVideo={vi.fn()}
      onToggleReference={vi.fn()}
      onAddShot={vi.fn()}
      onUseAsMusic={vi.fn()}
      onDownload={vi.fn()}
      onRemove={vi.fn()}
      {...handlers}
    />,
  );
  return handlers;
}

describe('再来一张', () => {
  it('says that it is a new paid request', () => {
    const handlers = renderBar(image, { ok: true, prompt: '海边的灯塔', mode: 'image' });
    const button = screen.getByRole('button', { name: /再来一张/ });
    expect(button.getAttribute('title')).toContain('再计费一次');
    fireEvent.click(button);
    expect(handlers.onRegenerate).toHaveBeenCalledTimes(1);
  });
});

describe('rejected video tasks', () => {
  it('do not offer to keep querying', () => {
    const job = {
      id: '',
      provider: 'ark' as const,
      status: 'rejected',
      prompt: 'p',
      config: preferenceOnly(defaults('ark')),
    };
    renderBar({ ...image, job }, null);
    expect(screen.queryByRole('button', { name: /继续查询/ })).toBeNull();
    cleanup();
    renderBar({ ...image, job: { ...job, status: 'paused' } }, null);
    expect(screen.getByRole('button', { name: /继续查询/ })).toBeTruthy();
  });
});

it.each([
  ['zh-CN', '加入音轨', '剪一段', '提取音频', '音频卡片'],
  ['en', 'Add to track', 'Trim', 'Extract audio', 'audio card'],
] as const)(
  'distinguishes placing audio on the timeline and extracting a new card in %s',
  (locale, add, cut, extract, hint) => {
    setLocale(locale);
    const handlers = renderBar({ ...image, kind: 'video', src: 'blob:fixture' }, null);
    const button = (name: string) => screen.getByRole('button', { name });
    fireEvent.click(button(add));
    expect(handlers.onAddSound).toHaveBeenCalledOnce();
    expect(handlers.onExtractAudio).not.toHaveBeenCalled();
    fireEvent.click(button(cut));
    expect(handlers.onTrim).toHaveBeenCalledOnce();
    const exportAudio = button(extract);
    expect(exportAudio.getAttribute('title')).toContain(hint);
    fireEvent.click(exportAudio);
    expect(handlers.onExtractAudio).toHaveBeenCalledOnce();
    expect(handlers.onAddSound).toHaveBeenCalledOnce();
    if (locale === 'en')
      for (const action of screen.getAllByRole('button'))
        expect(action.title + action.textContent).not.toMatch(/[\u3400-\u9fff]/);
  },
);

it.each([
  ['剪辑片段', 'Trimmed clip'],
  ['提取的音频', 'Extracted audio'],
] as const)('translates the stock label %s without renaming the saved card', (label, english) => {
  const card = { ...image, provider: undefined, src: 'blob:fixture', name: '片段甲', label };
  render(
    <CanvasCard
      card={card}
      selected={false}
      dragging={false}
      reference={false}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onDuration={vi.fn()}
    />,
  );
  expect(screen.getByText(label)).toBeTruthy();
  act(() => setLocale('en'));
  expect(screen.getByText(english)).toBeTruthy();
  expect(card.name).toBe('片段甲');
  expect(card.label).toBe(label);
  act(() => setLocale('zh-CN'));
  expect(screen.getByText(label)).toBeTruthy();
});
