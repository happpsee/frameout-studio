import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { JIANYING_DRAFT_ROOT } from '@frameout/shared';
import { saveDraft } from './jianying.ts';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

it('writes the draft into its own folder of the drafts, with its real path filled in', async () => {
  const drafts = await fs.mkdtemp(path.join(os.tmpdir(), 'jianying-'));
  await fs.mkdir(path.join(drafts, '雨夜'));
  const json = JSON.stringify({ path: `${JIANYING_DRAFT_ROOT}/media/0001.mp4` });
  const files = [
    { name: 'media/0001.mp4', data: bytes('video') },
    { name: 'draft_info.json', data: bytes(json) },
  ];
  const name = await saveDraft(drafts, '雨夜', files);
  expect(name).toBe('雨夜 (2)');
  const root = path.join(drafts, name);
  const written = JSON.parse(await fs.readFile(path.join(root, 'draft_info.json'), 'utf8'));
  expect(written.path).toBe(`${root}/media/0001.mp4`);
  for (const bad of ['../x.json', 'media/../../x.mp4', 'notes.txt'])
    await expect(saveDraft(drafts, 'x', [{ name: bad, data: bytes('') }])).rejects.toThrow();
  await fs.rm(drafts, { recursive: true });
});
