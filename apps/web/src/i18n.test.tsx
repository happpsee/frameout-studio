import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_KEY, systemLocale } from '@frameout/shared';
import { getLocale, initializeLocale, msg, setLocale, useLocale } from './i18n';
import LanguageSwitch from './ui/LanguageSwitch';
import { flushDesktopStorage, loadDesktopStorage } from './core/project/desktop-storage';

function Form() {
  useLocale();
  return (
    <>
      <LanguageSwitch />
      <label>
        {msg('提示词', 'Prompt')}
        <input />
      </label>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  initializeLocale();
});

describe('interface language', () => {
  it('chooses the first supported system language, with English as the fallback', () => {
    expect(systemLocale(['ja', 'zh-Hant', 'en-US'])).toBe('zh-CN');
    expect(systemLocale(['en-GB', 'zh-CN'])).toBe('en');
    expect(systemLocale(['sv'])).toBe('en');
  });

  it('switches the live interface without losing typed text and restores the saved choice', () => {
    setLocale('zh-CN');
    render(<Form />);
    const input = screen.getByRole('textbox', { name: '提示词' });
    fireEvent.change(input, { target: { value: '我的故事' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to English' }));
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBe(input);
    expect((input as HTMLInputElement).value).toBe('我的故事');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_KEY)).toBe('en');
    act(initializeLocale);
    expect(getLocale()).toBe('en');
    localStorage.setItem(LOCALE_KEY, 'zh-CN');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: LOCALE_KEY })));
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('uses the Electron system language and restores manual choices from desktop storage', async () => {
    const files = new Map<string, ArrayBuffer>();
    vi.stubGlobal('frameoutDesktop', {
      systemLocale: 'en',
      storage: {
        read: async (key: string) => files.get(key) ?? null,
        write: async (key: string, data: ArrayBuffer) => {
          files.set(key, data);
        },
      },
    });
    await loadDesktopStorage();
    initializeLocale();
    expect(getLocale()).toBe('en');
    setLocale('zh-CN');
    await flushDesktopStorage();
    expect(new TextDecoder().decode(files.get(LOCALE_KEY))).toBe('zh-CN');
    await loadDesktopStorage();
    initializeLocale();
    expect(getLocale()).toBe('zh-CN');
    expect(localStorage.getItem(LOCALE_KEY)).toBeNull();
  });
});
