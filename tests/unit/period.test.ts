import { describe, expect, it } from 'vitest';
import { dayIndex, paydayInMonth, periodFor, previousPeriod } from '../../src/lib/period';

describe('period', () => {
  it('paydayInMonth clamps payday to last day of month', () => {
    expect(paydayInMonth(2026, 11, 31)).toBe('2026-11-30');
    expect(paydayInMonth(2027, 2, 30)).toBe('2027-02-28');
    expect(paydayInMonth(2028, 2, 29)).toBe('2028-02-29');
  });

  it('payday 31 in December', () => {
    expect(periodFor(31, '2026-12-15')).toEqual({
      start: '2026-11-30',
      end: '2026-12-30',
      length: 31,
      nextPayday: '2026-12-31',
    });
  });

  it('payday 30 across February', () => {
    expect(periodFor(30, '2027-02-10')).toMatchObject({
      start: '2027-01-30',
      end: '2027-02-27',
      nextPayday: '2027-02-28',
    });
  });

  it('payday 29 across February', () => {
    expect(periodFor(29, '2027-02-10')).toMatchObject({
      start: '2027-01-29',
      end: '2027-02-27',
    });
  });

  it('payday 29 in leap February', () => {
    expect(periodFor(29, '2028-02-29')).toMatchObject({
      start: '2028-02-29',
      nextPayday: '2028-03-29',
    });
  });

  it('payday day itself starts a new period', () => {
    expect(periodFor(25, '2026-12-25').start).toBe('2026-12-25');
  });

  it('crosses year boundary cleanly when today >= payday in December or before payday in January', () => {
    expect(periodFor(25, '2026-12-25')).toEqual({
      start: '2026-12-25',
      end: '2027-01-24',
      length: 31,
      nextPayday: '2027-01-25',
    });
    expect(periodFor(25, '2027-01-10')).toEqual({
      start: '2026-12-25',
      end: '2027-01-24',
      length: 31,
      nextPayday: '2027-01-25',
    });
  });

  it('dayIndex is 1-based', () => {
    const p = periodFor(25, '2026-12-25');
    expect(dayIndex(p, '2026-12-25')).toBe(1);
    expect(dayIndex(p, '2026-12-27')).toBe(3);
  });

  it('previousPeriod returns the exact adjacent prior period', () => {
    const dec = periodFor(31, '2026-12-15');
    const prev = previousPeriod(dec, 31);
    expect(prev).toEqual({
      start: '2026-10-31',
      end: '2026-11-29',
      length: 30,
      nextPayday: dec.start,
    });

    const jan = periodFor(25, '2026-01-10');
    const prevJan = previousPeriod(jan, 25);
    expect(prevJan).toEqual({
      start: '2025-11-25',
      end: '2025-12-24',
      length: 30,
      nextPayday: jan.start,
    });
  });
});
