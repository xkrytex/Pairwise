export function formatRupiah(amount: bigint | number): string {
  if (typeof amount === 'number' && !Number.isFinite(amount)) {
    throw new RangeError('Amount must be a finite number');
  }

  const value = typeof amount === 'bigint' ? amount : BigInt(Math.trunc(amount));
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString();
  // Format manually so output stays identical across JS runtimes without Intl NBSP differences.
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}Rp${grouped}`;
}

export function parseRupiah(input: string): bigint | null {
  const trimmed = input.trim().replace(/^rp\s*/i, '');
  if (!trimmed) return null;

  const match = /^(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d+))?\s*(rb|ribu|k|jt|juta)?$/i.exec(trimmed);
  if (!match) return null;

  const [, intPart, decPart = '', suffix = ''] = match;
  const intDigits = intPart.replaceAll('.', '');
  const lowerSuffix = suffix.toLowerCase();
  const scale =
    lowerSuffix === 'jt' || lowerSuffix === 'juta'
      ? 6
      : lowerSuffix === 'rb' || lowerSuffix === 'ribu' || lowerSuffix === 'k'
        ? 3
        : 0;

  // Reject fractional rupiah results while keeping arbitrary-precision integer math.
  const overflowDigits = decPart.slice(scale);
  if (/[^0]/.test(overflowDigits)) return null;

  const fracDigits = decPart.slice(0, scale).padEnd(scale, '0');
  return BigInt(intDigits + fracDigits);
}
