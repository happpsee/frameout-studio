/** Keep the decimal value shown in a quote, including numbers written in scientific notation. */
function decimal(value: number) {
  const [mantissa, power] = value.toExponential().split('e');
  const digits = mantissa.replace('.', '');
  return { coefficient: BigInt(digits), exponent: Number(power) - (digits.length - 1) };
}

/** Price of a paid call in whole fen. An invalid price must never turn a generation into a free query. */
export function accountPriceFen(yuan: number, markup: number): number | null {
  if (!Number.isFinite(yuan) || yuan <= 0 || !Number.isFinite(markup) || markup < 1) return null;
  // A floating-point product like 150 * 1.12 can land just above 168 and cost an extra fen.
  const base = decimal(yuan);
  const rate = decimal(markup);
  const product = base.coefficient * rate.coefficient;
  const exponent = base.exponent + rate.exponent + 2; // 100 fen per yuan
  const scale = 10n ** BigInt(Math.abs(exponent));
  const fen = exponent < 0 ? (product + scale - 1n) / scale : product * scale;
  return fen <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(fen) : null;
}
