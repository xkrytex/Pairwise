import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayName,
  diffDays,
  formatDateLong,
  formatDateShort,
  formatDecimal,
  formatTime,
  todayIn,
} from '../../src/lib/dates';

describe('dates', () => {
  it('todayIn uses household zone', () => {
    expect(todayIn('Asia/Jakarta', new Date('2026-12-08T17:30:00Z'))).toBe('2026-12-09');
    expect(todayIn('UTC', new Date('2026-12-08T17:30:00Z'))).toBe('2026-12-08');
  });

  it('addDays performs pure UTC date arithmetic across months and leap years', () => {
    expect(addDays('2026-12-30', 2)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -2)).toBe('2026-12-30');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });

  it('diffDays returns b - a in whole days', () => {
    expect(diffDays('2026-12-08', '2026-12-08')).toBe(0);
    expect(diffDays('2026-11-30', '2026-12-30')).toBe(30);
    expect(diffDays('2026-12-10', '2026-12-08')).toBe(-2);
  });

  it('formats Indonesian day names and short/long dates', () => {
    expect(dayName('2026-12-08')).toBe('Selasa');
    expect(dayName('2026-12-06')).toBe('Minggu');
    expect(formatDateShort('2026-12-08')).toBe('8 Des');
    expect(formatDateLong('2026-12-08')).toBe('Selasa, 8 Des 2026');
  });

  it('formatDecimal uses comma separator', () => {
    expect(formatDecimal(4.33, 1)).toBe('4,3');
    expect(formatDecimal(4, 1)).toBe('4,0');
    expect(formatDecimal(12.345, 2)).toBe('12,35');
  });

  it('formatTime formats 24-hour HH.MM in household timezone', () => {
    expect(formatTime('2026-12-08T23:00:00Z', 'Asia/Jakarta')).toBe('06.00');
    expect(formatTime('2026-12-08T17:05:00Z', 'Asia/Jakarta')).toBe('00.05');
  });
});
