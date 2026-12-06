// The text of a document handed to the assistant: plain text as it is, a Word file (.docx) by its
// paragraphs. A .docx is a zip; the browser's own inflater opens it, so nothing is downloaded.
import { msg } from '../../i18n';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The bytes of one file in a zip, or null when it is not there. */
async function unzip(data: ArrayBuffer, name: string) {
  const view = new DataView(data);
  let end = data.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return null;
  let at = view.getUint32(end + 16, true);
  for (let count = view.getUint16(end + 10, true); count > 0; count--) {
    if (view.getUint32(at, true) !== 0x02014b50) return null;
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const skip = nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const entry = new TextDecoder().decode(new Uint8Array(data, at + 46, nameLength));
    if (entry === name) {
      const local = view.getUint32(at + 42, true);
      const start =
        local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const bytes = new Uint8Array(data, start, size);
      if (method === 0) return bytes;
      if (method !== 8) return null;
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    at += 46 + skip;
  }
  return null;
}

/** A Word document's paragraphs, one per line, with its tabs and line breaks kept. */
export async function wordText(data: ArrayBuffer) {
  const xml = await unzip(data, 'word/document.xml');
  if (!xml) throw new Error(msg('读不出这个 Word 文件', 'Could not read this Word file'));
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
  return [...doc.getElementsByTagNameNS(WORD, 'p')]
    .map(paragraph =>
      [...paragraph.getElementsByTagNameNS(WORD, '*')]
        .map(node =>
          node.localName === 't'
            ? node.textContent
            : node.localName === 'tab'
              ? '\t'
              : node.localName === 'br'
                ? '\n'
                : '',
        )
        .join(''),
    )
    .join('\n');
}

/** Whether a file is a document the assistant reads, rather than media for the canvas. */
export const isDocument = (file: File) =>
  /\.(txt|md|docx?|pdf)$/i.test(file.name) || file.type.startsWith('text/');

/** A document's text. Throws with what to do when the assistant cannot read it. */
export async function documentText(file: File) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.docx')) return wordText(await file.arrayBuffer());
  if (name.endsWith('.doc'))
    throw new Error(
      msg(
        '旧版 .doc 读不了，请在 Word 里另存为 .docx 再交给我',
        'Save the .doc as .docx in Word first',
      ),
    );
  if (name.endsWith('.pdf'))
    throw new Error(
      msg(
        'PDF 还读不了，请把里面的文字复制出来贴进来',
        'PDFs cannot be read yet: copy the text and paste it',
      ),
    );
  return file.text();
}
