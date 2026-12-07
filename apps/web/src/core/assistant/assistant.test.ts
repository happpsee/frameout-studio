import { expect, it } from 'vitest';
import type { Card, ProjectState } from '../../types';
import { assistantSteps } from './assistant-steps';
import { wordText } from './read-document';
import { plainHan } from './read-pdf';

const shot = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  x: 0,
  y: 0,
  name: id,
  src: 'a',
  kind: 'image',
  storyboard: { seconds: 5, framing: '', motion: '', dialogue: '' },
  ...extra,
});
const project = (cards: Card[], sequence: string[] = []) =>
  ({
    cards,
    sequence: sequence.map(cardId => ({ id: cardId, cardId })),
    notes: [{ id: 'n', x: 0, y: 0, kind: 'script', title: '脚本', text: '老周进门。' }],
  }) as unknown as ProjectState;
const now = (p: ProjectState) => assistantSteps(p, null).find(step => step.state === 'now')?.key;

it('points at the first step not done, from the script to the film', () => {
  expect(now({ ...project([]), notes: [] })).toBe('script');
  expect(now(project([]))).toBe('shots');
  expect(now(project([shot('1'), shot('2', { label: '待生成', src: '' })]))).toBe('pictures');
  const video = { id: 'v', x: 0, y: 0, name: 'v', src: 'v', kind: 'video', sourceId: '1' } as Card;
  expect(now(project([shot('1'), video]))).toBe('film');
  expect(
    assistantSteps(project([shot('1'), video]), null).find(s => s.key === 'videos'),
  ).toMatchObject({ done: 1, total: 1, state: 'done' });
});

/** A zip holding one stored file, as a .docx is. */
function zip(name: string, text: string) {
  const file = new TextEncoder().encode(name);
  const data = new TextEncoder().encode(text);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint32(18, data.length, true);
  local.setUint16(26, file.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint32(20, data.length, true);
  central.setUint16(28, file.length, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, 1, true);
  end.setUint32(16, 30 + file.length + data.length, true);
  const parts = [local, file, data, central, file, end].map(part =>
    part instanceof DataView ? new Uint8Array(part.buffer) : part,
  );
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => (bytes.set(part, at), at + part.length), 0);
  return bytes.buffer;
}

it('reads a Word file paragraph by paragraph', async () => {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const xml = `<w:document ${w}><w:body><w:p><w:r><w:t>第一集</w:t></w:r></w:p><w:p><w:r><w:t>老周：</w:t></w:r><w:r><w:t>东西带来了？</w:t></w:r></w:p></w:body></w:document>`;
  expect(await wordText(await zip('word/document.xml', xml))).toBe('第一集\n老周：东西带来了？');
});

it('puts look-alike radicals from PDF fonts back as characters, and keeps Chinese punctuation', () => {
  expect(plainHan('⽼周推着三轮⻋⾛进夜市，⼀盏盏亮起。')).toBe(
    '老周推着三轮车走进夜市，一盏盏亮起。',
  );
});
