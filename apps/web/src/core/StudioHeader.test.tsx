import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../i18n';
import StudioHeader from './StudioHeader';

afterEach(() => {
  cleanup();
  useLocaleWithoutPage('zh-CN');
});

it.each(['zh-CN', 'en'] as const)(
  'keeps icon-only film actions named and operable in %s',
  async locale => {
    useLocaleWithoutPage(locale);
    const actions = [
      [locale === 'en' ? 'Export film' : '导出成片', vi.fn()],
      [locale === 'en' ? 'Fine cut' : '精剪', vi.fn()],
      [locale === 'en' ? 'Preview film' : '预览成片', vi.fn()],
    ] as const;
    const header = (hasShots: boolean) => (
      <StudioHeader
        title="Demo"
        saveStatus=""
        hasShots={hasShots}
        workflowOpen={false}
        onHome={vi.fn()}
        onHelp={vi.fn()}
        onToggleWorkflow={vi.fn()}
        onSettings={vi.fn()}
        onExportProject={vi.fn()}
        onExportVideo={actions[0][1]}
        onFineCut={actions[1][1]}
        onPreview={actions[2][1]}
      />
    );
    const { rerender } = render(header(false));
    // jsdom does not apply media queries. Simulate the compact header's hidden labels.
    for (const [name] of actions) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name });
      button.querySelector<HTMLElement>('span:not([data-icon])')!.hidden = true;
      expect(button.disabled).toBe(true);
    }
    rerender(header(true));
    for (const [name, callback] of actions) {
      const button = screen.getByRole('button', { name });
      await userEvent.click(button);
      expect(callback).toHaveBeenCalledOnce();
    }
  },
);
