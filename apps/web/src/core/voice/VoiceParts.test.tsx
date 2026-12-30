import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loadRememberedKeys, rememberedKey } from '../../shell/settings/secrets';
import { VoiceKeyField } from './VoiceParts';
import { saveVoiceKey } from './voices';

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await loadRememberedKeys();
  await saveVoiceKey('', false);
});

it('keeps the voice key editable after a failed write and only confirms a successful retry', async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error('private error'))
    .mockResolvedValue(undefined);
  vi.stubGlobal('frameoutDesktop', {
    platform: 'darwin',
    secrets: { available: async () => true, read: async () => ({}), write },
  });
  await loadRememberedKeys();
  const onSaved = vi.fn();
  render(<VoiceKeyField onSaved={onSaved} />);
  const input = screen.getByLabelText<HTMLInputElement>(/豆包语音 API Key/);
  fireEvent.change(input, { target: { value: 'voice-fixture' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const warning = await screen.findByRole('alert');
  expect(warning.textContent).toContain('请重试');
  expect(document.body.textContent).not.toContain('private error');
  expect(document.body.textContent).not.toContain('voice-fixture');
  expect(input.value).toBe('voice-fixture');
  expect(onSaved).not.toHaveBeenCalled();
  expect(rememberedKey('doubao-voice')).toBe('');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '已保存' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledTimes(2);
  expect(rememberedKey('doubao-voice')).toBe('voice-fixture');
});
