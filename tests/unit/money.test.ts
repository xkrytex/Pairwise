import { describe, expect, it, test } from 'vitest';
import { formatRupiah, parseRupiah } from '../../src/lib/money';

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

describe('parseRupiah', () => {
  it.each([
    ['25rb', 25000n],
    ['25 ribu', 25000n],
    ['25k', 25000n],
    ['1,2jt', 1200000n],
    ['1,25 juta', 1250000n],
    ['1.250.000', 1250000n],
    ['Rp 50.000', 50000n],
    ['rp50.000', 50000n],
    ['800rb', 800000n],
    ['0', 0n],
    ['1,2500rb', 1250n],
    ['5,00', 5n],
    ['1.250,5jt', 1250500000n],
    ['9999999999999999jt', 9999999999999999000000n],
  ])('parseRupiah(%s) -> %s', (input, expected) => {
    expect(parseRupiah(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    'Rp',
    'abc',
    '-5000',
    '+5000',
    '1,2,3jt',
    '12.34.5',
    '1234.567',
    '1.25',
    '1,25',
    '0,0001rb',
    '1,jt',
    ',5jt',
    '1 2 3',
  ])('parseRupiah rejects %s', (input) => {
    expect(parseRupiah(input)).toBeNull();
  });
});
