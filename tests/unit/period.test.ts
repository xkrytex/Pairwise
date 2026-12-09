import { describe, expect, it } from 'vitest';
import {
  billDueDate,
  dayIndex,
  earlySalaryDays,
  paydayInMonth,
  periodFor,
  previousPeriod,
  resolvePeriod,
  resolvePreviousPeriod,
} from '../../src/lib/period';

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

  it('resolvePeriod matches periodFor when closes is empty', () => {
    expect(resolvePeriod(25, [], '2026-12-09')).toEqual(
      periodFor(25, '2026-12-09'),
    );
  });

  it('resolvePeriod handles an early close across payday until normal next payday', () => {
    const closes = ['2026-12-22'];
    const earlyPeriod = {
      start: '2026-12-22',
      end: '2027-01-24',
      length: 34,
      nextPayday: '2027-01-25',
    };

    expect(resolvePeriod(25, closes, '2026-12-22')).toEqual(earlyPeriod);
    expect(resolvePeriod(25, closes, '2026-12-25')).toEqual(earlyPeriod);
    expect(resolvePeriod(25, closes, '2027-01-24')).toEqual(earlyPeriod);
    expect(resolvePeriod(25, closes, '2027-01-25')).toEqual({
      start: '2027-01-25',
      end: '2027-02-24',
      length: 31,
      nextPayday: '2027-02-25',
    });
    expect(resolvePeriod(25, closes, '2026-12-21')).toEqual(
      periodFor(25, '2026-12-21'),
    );
  });

  it('resolvePeriod matches periodFor on a normal close', () => {
    expect(resolvePeriod(25, ['2026-12-25'], '2026-12-25')).toEqual(
      periodFor(25, '2026-12-25'),
    );
  });

  it('resolvePeriod selects the latest close on or before today regardless of array order', () => {
    const closes = ['2027-02-25', '2026-11-25', '2026-12-22'];
    expect(resolvePeriod(25, closes, '2026-12-26')).toEqual({
      start: '2026-12-22',
      end: '2027-01-24',
      length: 34,
      nextPayday: '2027-01-25',
    });
  });

  it('resolvePreviousPeriod clamps the prior period before an early close', () => {
    const closes = ['2026-12-22'];
    const earlyPeriod = resolvePeriod(25, closes, '2026-12-22');

    expect(resolvePreviousPeriod(25, closes, earlyPeriod)).toEqual({
      start: '2026-11-25',
      end: '2026-12-21',
      length: 27,
      nextPayday: '2026-12-22',
    });

    const following = resolvePeriod(25, closes, '2027-01-25');
    expect(resolvePreviousPeriod(25, closes, following)).toEqual(earlyPeriod);
  });

  it('billDueDate finds the due date inside the period and clamps end-of-month dates', () => {
    const novDec = periodFor(25, '2026-12-09');
    expect(billDueDate(1, novDec)).toBe('2026-12-01');
    expect(billDueDate(28, novDec)).toBe('2026-11-28');

    const janFeb2026 = periodFor(30, '2026-02-10');
    expect(billDueDate(31, janFeb2026)).toBe('2026-01-31');

    const earlyDec = resolvePeriod(25, ['2026-12-22'], '2026-12-22');
    expect(billDueDate(23, earlyDec)).toBe('2026-12-23');

    const shortenedNov = resolvePreviousPeriod(25, ['2026-12-22'], earlyDec);
    expect(billDueDate(23, shortenedNov)).toBeNull();

    const febOnly = {
      start: '2026-02-01',
      end: '2026-02-28',
      length: 28,
      nextPayday: '2026-03-01',
    };
    expect(billDueDate(31, febOnly)).toBe('2026-02-28');

    const leapFebOnly = {
      start: '2028-02-01',
      end: '2028-02-29',
      length: 29,
      nextPayday: '2028-03-01',
    };
    expect(billDueDate(30, leapFebOnly)).toBe('2028-02-29');
    expect(billDueDate(0, novDec)).toBeNull();
    expect(billDueDate(32, novDec)).toBeNull();
  });

  it('resolvePeriod handles leap-year early close with startDay 30', () => {
    expect(resolvePeriod(30, ['2028-02-26'], '2028-02-26')).toEqual({
      start: '2028-02-26',
      end: '2028-03-29',
      length: 33,
      nextPayday: '2028-03-30',
    });
  });

  it('earlySalaryDays returns 1..5 only within 1 to 5 days before nextPayday', () => {
    const novDec = periodFor(25, '2026-12-09');
    expect(earlySalaryDays('2026-12-20', novDec)).toBe(5);
    expect(earlySalaryDays('2026-12-19', novDec)).toBeNull();
    expect(earlySalaryDays('2026-12-24', novDec)).toBe(1);
    expect(earlySalaryDays('2026-12-25', novDec)).toBeNull();
  });
});
