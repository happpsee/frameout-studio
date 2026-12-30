import { Blob as NodeBlob } from 'node:buffer';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import { initialState } from '../project/project';
import FilmDeliveryDialog from './FilmDeliveryDialog';
import { editPackage } from './edit-delivery';

beforeEach(() => {
  setLocale('en');
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale('zh-CN');
});

function film() {
  const project = initialState();
  project.cards = [
    { id: 'port', kind: 'video', name: '港口', x: 0, y: 0, duration: 4, src: 'blob:port' },
  ];
  project.sequence = [{ id: 's', cardId: 'port', duration: 3 }];
  project.subtitles = [{ id: 'caption', text: '归来', at: 0, length: 1 }];
  return project;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function open(project = film(), allowNarration = true) {
  render(
    <FilmDeliveryDialog
      project={project}
      update={vi.fn()}
      onClose={vi.fn()}
      shotId="s"
      onImportNarration={allowNarration ? vi.fn() : undefined}
    />,
    { reactStrictMode: true },
  );
}
it('uses the selected language in the handoff tools and keeps the shot name and the selected voice', async () => {
  const voices = [
    { name: '云', locale: 'zh-CN' },
    { name: 'Lily', locale: 'en-US' },
  ];
  vi.stubGlobal('frameoutDesktop', {
    speech: { capabilities: async () => ({ voices, whisper: true, model: '海岸.bin' }) },
  });
  open();
  expect(screen.getByRole('navigation', { name: 'Post-production' })).toBeTruthy();
  expect(screen.getByText(/edit.mlt/)).toBeTruthy();
  click('Narration');
  const voice = (await screen.findByRole('combobox', {
    name: 'System voice',
  })) as HTMLSelectElement;
  expect(voice.value).toBe('Lily');
  fireEvent.change(voice, { target: { value: '云' } });
  fireEvent.change(screen.getByLabelText('Script'), { target: { value: '港口的早晨' } });
  expect(voice.value).toBe('云');
  expect(screen.getByRole('button', { name: 'Generate narration' })).toBeTruthy();
  click('Subtitles');
  expect(screen.getByRole('option', { name: 'Shot 1 · 港口' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Change model · 海岸.bin' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Transcribe to subtitles' })).toBeTruthy();
});

it('explains missing inputs instead of leaving unusable panels', async () => {
  vi.stubGlobal('frameoutDesktop', {
    speech: { capabilities: async () => ({ voices: [], whisper: true, model: 'model.bin' }) },
  });
  const project = initialState();
  project.sequence = [];
  open(project);
  click('Narration');
  expect(screen.getByText(/Add a shot/)).toBeTruthy();
  click('Subtitles');
  expect(await screen.findByText(/Add a video or audio clip/)).toBeTruthy();
});

it('omits unavailable narration and explains missing media in English', async () => {
  const project = film();
  project.cards = [];
  open(project, false);
  expect(screen.queryByRole('button', { name: /Narration|镜头旁白/ })).toBeNull();
  click('Download editable project ZIP');
  expect(await screen.findByText(/Restore the missing media/)).toBeTruthy();
  click('Subtitles');
  expect(screen.getByText(/desktop app.*Whisper/)).toBeTruthy();
});

it('keeps bilingual Shotcut instructions and localizes lane names without translating user media or captions', async () => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('video', { headers: { 'Content-Type': 'video/mp4' } })),
  );
  const project = film();
  const english = await (await editPackage(project)).text();
  expect(english).toContain('open edit.mlt in Shotcut');
  expect(english).toContain('>Picture</property>');
  expect(english).toContain('>Original audio</property>');
  setLocale('zh-CN');
  const chinese = await (await editPackage(project)).text();
  expect(chinese).toContain('解压整个目录');
  expect(chinese).toContain('>画面</property>');
  for (const text of [english, chinese]) {
    expect(text).toContain('港口');
    expect(text).toContain('归来');
    expect(text).toContain('subtitles.srt');
  }
});
