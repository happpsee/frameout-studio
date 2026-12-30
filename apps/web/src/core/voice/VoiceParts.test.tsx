import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loadRememberedKeys, rememberedKey } from '../../shell/settings/secrets';
import { login, resetAccountForTests, setSource } from '../../shell/settings/account';
import { VoiceKeyField, VoicePicker } from './VoiceParts';
import { saveVoiceKey } from './voices';

afterEach(async () => {
  cleanup();
  resetAccountForTests();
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

async function renderSample(markup: number) {
  const api = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ account: { email: 'test@example.org', balance_fen: 100 }, token: 'session' }),
    )
    .mockResolvedValueOnce(Response.json({ markup }));
  vi.stubGlobal('fetch', api);
  await login('test@example.org', 'local-test', false);
  setSource('voice', 'account');
  render(
    <VoicePicker
      label="声音"
      sample={'字'.repeat(312) + 'a'}
      value="multi_male_m191_v3_uranus_bigtts"
      onChange={vi.fn()}
    />,
  );
  return { api, button: screen.getByRole<HTMLButtonElement>('button') };
}

it('shows the same rounded amount on the sample button as the account service', async () => {
  const { button } = await renderSample(2.24);
  await waitFor(() => expect(button.textContent).toBe('试听 ¥0.21'));
  expect(button.disabled).toBe(false);
});

it('disables samples if an older service sends a finite but unusable voice rate', async () => {
  const { api, button } = await renderSample(Number.MAX_VALUE);
  await waitFor(() => expect(button.title).toContain('账号配音暂不可用'));
  expect(button.textContent).toBe('试听');
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(api.mock.calls.map(([path]) => path)).toEqual(['/api/account/login', '/api/voice/rate']);
});
