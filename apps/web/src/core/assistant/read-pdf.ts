// The text of a PDF, read with pdf.js (Apache-2.0), loaded only when a PDF is handed over. Chinese
// PDFs often name a standard character map instead of carrying one; those maps ship with the app.
import { msg } from '../../i18n';

const CMAPS = import.meta.glob<string>('../../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url',
  import: 'default',
  eager: true,
});
const cmapUrl = (name: string) =>
  Object.entries(CMAPS).find(([path]) => path.endsWith(`/${name}`))?.[1];

/** Hands pdf.js the character maps it asks for; it needs nothing else to read text. */
class BundledData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const url = kind === 'cMapUrl' ? cmapUrl(filename) : undefined;
    if (!url) throw new Error(`No ${kind} ${filename}`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

// Some fonts map common characters to look-alike radicals (⽼ for 老, ⻋ for 车); they are put back,
// or names and lines would not match. Kangxi radicals have a standard equivalent; the supplement's
// simplified forms do not, so those are listed. Other characters are left alone: full-width
// punctuation must stay as it is.
const SUPPLEMENT: Record<string, string> = Object.fromEntries(
  [
    ...'⺠民⻅见⻆角⻋车⻓长⻔门⻘青⻙韦⻚页⻛风⻜飞⻝食⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻬齐⻮齿⻰龙⻳龟⻉贝⻊足⻄西⺟母⺩王⻁虎',
  ].flatMap((char, index, all) => (index % 2 ? [] : [[char, all[index + 1]]])),
);
export const plainHan = (text: string) =>
  text
    .replace(/[\u2f00-\u2fdf]/g, char => char.normalize('NFKC'))
    .replace(/[\u2e80-\u2eff]/g, char => SUPPLEMENT[char] ?? char);

/** A PDF's text, a line for each line of the page, pages one after another. */
export async function pdfText(data: ArrayBuffer) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc ||= (
    await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  ).default;
  const task = pdfjs.getDocument({
    data,
    cMapUrl: 'bundled/',
    useWorkerFetch: false,
    BinaryDataFactory: BundledData,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  try {
    const document = await task.promise;
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      pages.push(
        items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''),
      );
    }
    const text = plainHan(pages.join('\n'))
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text)
      throw new Error(
        msg(
          '这个 PDF 里没有文字，可能是扫描的图片。请把文字复制出来贴进来',
          'This PDF has no text, it may be scanned. Paste the text instead',
        ),
      );
    return text;
  } finally {
    void task.destroy();
  }
}
