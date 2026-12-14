import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { officialCatalog, parseVideoManifest, setCatalog } from '@frameout/shared';
import CustomVideoImport from './CustomVideoImport';
import { customKeyValue, saveCustomKey } from './custom-videos';
import { defaults } from './preferences';
import { resetAccountForTests, setSource, sourced } from './account';
import { loadRememberedKeys } from './secrets';

const manifest = {
  id: 'remote-video',
  label: 'Remote Video',
  baseUrl: 'https://VIDEO.example.test/v1/',
  authScheme: 'Bearer',
  defaultModel: 'test-model',
  durations: [3, 6],
  resolutions: ['1080p'],
  routes: { create: '^/jobs$', poll: '^/jobs/(.+)$' },
  create: { path: '/jobs', body: {} },
  poll: { path: '/jobs/{{taskId}}' },
  response: { taskId: '', status: '', video: '' },
  statuses: { pending: 'queued' },
};

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  setCatalog(officialCatalog());
  resetAccountForTests();
  await loadRememberedKeys();
});

it('shows the confirmed address and sends the manifest only if the user accepts', async () => {
  const video = parseVideoManifest(manifest);
  const fetch = vi.fn(async () => new Response(JSON.stringify({ video })));
  vi.stubGlobal('fetch', fetch);
  const onImported = vi.fn();
  render(<CustomVideoImport onImported={onImported} />);
  const file = new File([JSON.stringify(manifest)], 'test.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => JSON.stringify(manifest) });
  const picker = screen.getByLabelText(/Import a video service manifest|导入视频服务清单/);
  const choose = () => fireEvent.change(picker, { target: { files: [file] } });

  choose();
  await screen.findByText(video.baseUrl);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Cancel|取消/ }));
  expect(screen.queryByText(video.baseUrl)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();

  choose();
  fireEvent.click(await screen.findByRole('button', { name: /Confirm and import|确认并导入/ }));
  await waitFor(() => expect(onImported).toHaveBeenCalledWith(video.id));
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/providers/manifests', {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(video),
  });
});

it('binds remembered keys to the approved address and scheme', async () => {
  const video = { ...parseVideoManifest(manifest), id: 'bound-video' };
  const secrets = { 'manifest-bound-video': 'old-unscoped-key' };
  vi.stubGlobal('frameoutDesktop', {
    secrets: {
      available: async () => true,
      read: async () => secrets,
      write: async (id: keyof typeof secrets, value: string) => {
        secrets[id] = value;
      },
    },
  });
  await loadRememberedKeys();
  expect(customKeyValue(video)).toBe('');
  await saveCustomKey(video, 'new-scoped-key', true);
  expect(customKeyValue(video)).toBe('new-scoped-key');
  expect(secrets['manifest-bound-video']).toContain(encodeURIComponent(video.baseUrl));
  expect(customKeyValue({ ...video, authScheme: 'Token' })).toBe('');

  const moved = { ...video, baseUrl: 'https://new.example.test/v1' };
  setCatalog({ ...officialCatalog(), videos: [moved] });
  setSource('video', `manifest:${video.id}`);
  expect(sourced(defaults('ark'), 'video')).toMatchObject({
    key: '',
    baseUrl: moved.baseUrl,
    duration: 3,
    resolution: '1080p',
  });
});
