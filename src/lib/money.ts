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
