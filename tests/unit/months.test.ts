import { describe, expect, it } from 'vitest';
import {
  addMonths,
  monthLabel,
  monthOf,
  monthsBetween,
} from '../../src/lib/months';

describe('months helpers', () => {
  it('formats YYYY-MM with Indonesian 3-letter month abbreviations', () => {
    expect(monthLabel('2028-01')).toBe('Jan 2028');
    expect(monthLabel('2027-05')).toBe('Mei 2027');
    expect(monthLabel('2027-08')).toBe('Agu 2027');
    expect(monthLabel('2026-10')).toBe('Okt 2026');
    expect(monthLabel('2026-12')).toBe('Des 2026');
  });

  it('adds positive, zero, and negative months across year boundaries', () => {
    expect(addMonths('2026-12', 13)).toBe('2028-01');
    expect(addMonths('2026-12', 0)).toBe('2026-12');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-12', 12)).toBe('2027-12');
    expect(addMonths('2027-03', -15)).toBe('2025-12');
  });

  it('extracts YearMonth from LocalDate', () => {
    expect(monthOf('2026-12-08')).toBe('2026-12');
    expect(monthOf('2027-03-01')).toBe('2027-03');
  });

  it('computes signed month distance between two YearMonths', () => {
    expect(monthsBetween('2026-12', '2027-03')).toBe(3);
    expect(monthsBetween('2026-12', '2026-12')).toBe(0);
    expect(monthsBetween('2027-03', '2026-12')).toBe(-3);
    expect(monthsBetween('2026-12', '2027-08')).toBe(8);
  });
});
