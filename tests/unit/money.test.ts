import { describe, expect, test } from 'vitest';
import { formatRupiah } from '../../src/lib/money';

describe('formatRupiah', () => {
  test('formats rupiah with dot thousands separator and no decimals', () => {
    expect(formatRupiah(1250000n)).toBe('Rp1.250.000');
    expect(formatRupiah(0)).toBe('Rp0');
    expect(formatRupiah(-5000n)).toBe('-Rp5.000');
  });

  test('handles small and negative numbers consistently', () => {
    expect(formatRupiah(500)).toBe('Rp500');
    expect(formatRupiah(-500)).toBe('-Rp500');
    expect(formatRupiah(1000000000n)).toBe('Rp1.000.000.000');
  });
});
