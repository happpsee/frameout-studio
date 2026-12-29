// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import { downloadFile } from '../../ui/download-file';
import type { UsageEntry } from '../../core/generation/usage-history';
import UsageReport from './UsageReport';

vi.mock('../../ui/download-file', () => ({ downloadFile: vi.fn() }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  useLocaleWithoutPage('en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  useLocaleWithoutPage('zh-CN');
});

const base: UsageEntry = {
  id: 'private-job',
  provider: 'ark',
  model: 'seed',
  kind: 'video',
  state: 'finished',
  yuan: 4.5,
  at: Date.now() - 60000,
};

async function openReport(
  projects: { title: string; deletedAt?: number; usage?: Partial<UsageEntry>[] }[],
) {
  const index = projects.map(({ title, deletedAt, usage }, i) => {
    const id = 'project' + i;
    if (usage)
      localStorage.setItem(
        'frameout-project-' + id,
        JSON.stringify({
          version: 1,
          cards: [],
          sequence: [],
          title,
          usage: usage.map(row => ({
            ...base,
            prompt: 'a private prompt',
            src: 'https://private.test',
            ...row,
          })),
        }),
      );
    return { id, title, deletedAt };
  });
  localStorage.setItem('frameout-projects-v1', JSON.stringify({ version: 1, projects: index }));
  render(<UsageReport close={() => {}} />);
  return screen.findByRole<HTMLButtonElement>('button', { name: /Export CSV|导出 CSV/ });
}

async function download(button: HTMLButtonElement) {
  fireEvent.click(button);
  const [blob, filename] = vi.mocked(downloadFile).mock.calls.at(-1)!;
  expect(blob.type).toMatch(/^text\/csv/);
  expect(filename).toMatch(/^frameout-usage.*\.csv$/);
  const bytes = await new Promise<Uint8Array>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });
  expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
  return new TextDecoder().decode(bytes).trimEnd().split('\r\n');
}
const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

test('exports just the current results, preserving restored copies and original completion dates', async () => {
  const old = Date.now() - 10 * 86400000;
  const button = await openReport([
    {
      title: 'Archive',
      usage: [
        { at: old, yuan: null },
        { id: 'other-model', model: 'skip', at: base.at - 10 },
        { id: 'other-provider', provider: 'other' },
        { id: 'recent', yuan: 0 },
      ],
    },
    { title: 'Restored', deletedAt: Date.now(), usage: [{}] },
  ]);
  const lines = await download(button);
  expect(lines).toHaveLength(5);
  expect(lines[0]).toContain('Estimated cost (CNY)');
  expect(lines.at(-1)).toContain(new Date(old).toISOString());
  expect(lines.at(-1)).toContain('Archive / Restored (Trash)');
  expect(lines.at(-1)).toContain('4.50');
  expect(lines.join('')).not.toMatch(/private|project0|other-model/);
  choose('Date range', '7');
  choose('Provider', 'ark');
  choose('Model', 'seed');
  const filtered = await download(button);
  expect(filtered).toHaveLength(2);
  expect(filtered[1]).toContain('0.00');
  expect(filtered[1]).not.toMatch(/Restored|skip|other/);
  choose('Projects', 'project1');
  const restored = await download(button);
  expect(restored).toHaveLength(2);
  expect(restored[1]).toContain('Restored (Trash)');
  expect(restored[1]).not.toContain('Archive');
  expect(restored[1]).toContain('4.50');
});

test('separates failures, unknown prices and dates, and sanitizes spreadsheet text', async () => {
  useLocaleWithoutPage('zh-CN');
  const button = await openReport([
    {
      title: ' =SUM(1,2)',
      usage: [
        { provider: '\t+1', model: '@a,"b"\nnext', kind: 'image' },
        { id: 'failed', at: 0, state: 'failed', yuan: 9, model: '-123' },
        { id: 'unknown', at: 1e20, yuan: null, model: 'https://secret.test/model?query=private' },
      ],
    },
  ]);
  const lines = await download(button);
  expect(lines).toHaveLength(4);
  expect(lines[0]).toContain('估算费用');
  const content = lines.join('');
  expect(content).not.toMatch(/secret|private|9\.00/);
  expect(content).toContain("'=SUM(1,2)");
  expect(content).toContain("'+1");
  expect(content).toContain(`'@a,""b"" next`);
  expect(content).toContain("'-123");
  expect(content).toContain('图片');
  expect(content).toContain('暂无报价');
  expect(content).toContain('失败');
  expect(screen.getByText('¥4.50', { selector: 'p > strong' })).toBeTruthy();
  expect(screen.getAllByText(/日期未记录/)).toHaveLength(2);
  choose('时间', '7');
  expect(await download(button)).toHaveLength(2);
});

test('prevents incomplete all-project exports but still allows a readable single project', async () => {
  const button = await openReport([
    { title: 'Missing' },
    { title: 'Studio', usage: [{}] },
    { title: 'Studio', usage: [] },
  ]);
  expect(screen.getByRole('alert').textContent).toContain('Missing');
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(downloadFile).not.toHaveBeenCalled();
  choose('Projects', 'project1');
  expect(button.disabled).toBe(false);
  expect((await download(button))[1]).toContain('Studio (1)');
  choose('Projects', 'project2');
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/No generation records/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/[一-龥]/);
});

test('distinguishes a generated project suffix from an existing project name', async () => {
  const button = await openReport([
    { title: 'Studio', usage: [{}] },
    { title: 'Studio', usage: [{}] },
    { title: 'Studio (1)', usage: [{}] },
  ]);
  const choices = screen.getByLabelText<HTMLSelectElement>('Projects').options;
  const names = Array.from(choices)
    .slice(1)
    .map(option => option.text);
  expect(new Set(names).size).toBe(3);
  const lines = await download(button);
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain(names.join(' / '));
});

test('handles unrecorded model names on legacy generated cards without serializing their contents', async () => {
  localStorage.setItem(
    'frameout-projects-v1',
    JSON.stringify({ version: 1, projects: [{ id: 'legacy', title: 'Demo' }] }),
  );
  localStorage.setItem(
    'frameout-project-legacy',
    JSON.stringify({
      version: 1,
      sequence: [],
      cards: [
        {
          id: 'private-legacy',
          x: 0,
          y: 0,
          kind: 'image',
          model: { text: 'private' },
          provider: 'custom',
          generatedAt: new Date(base.at).toISOString(),
          src: 'https://private.test/image',
        },
      ],
    }),
  );
  render(<UsageReport close={() => {}} />);
  const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Export CSV' });
  const lines = await download(button);
  expect(lines[1]).toContain('Not recorded');
  expect(lines[1]).not.toContain('private');
});
