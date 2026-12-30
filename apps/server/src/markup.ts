/** Account billing only. A malformed override must never silently change the price. */
export function readMarkup(value = ''): number {
  const text = value.trim();
  if (!text) return 1;
  const markup = Number(text);
  if (
    !/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
    !Number.isFinite(markup) ||
    markup < 1
  )
    throw new Error('FRAMEOUT_MARKUP 需为大于等于 1 的有限十进制数或留空');
  return markup;
}
