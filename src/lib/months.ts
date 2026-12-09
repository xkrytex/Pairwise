import type { LocalDate } from './dates';

export type YearMonth = string;

export const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
] as const;

export const MONTHS_LONG = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

function parseYearMonth(ym: YearMonth): [number, number] {
  const parts = ym.split('-');
  if (parts.length !== 2) {
    throw new RangeError(`Invalid YearMonth: ${ym}`);
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    throw new RangeError(`Invalid YearMonth: ${ym}`);
  }
  return [year, month];
}

export function monthLabel(ym: YearMonth): string {
  const [year, month] = parseYearMonth(ym);
  return `${MONTHS_SHORT[month - 1]} ${year}`;
}

export function addMonths(ym: YearMonth, n: number): YearMonth {
  const [year, month] = parseYearMonth(ym);
  const total = year * 12 + (month - 1) + n;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (((total % 12) + 12) % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function monthOf(d: LocalDate): YearMonth {
  const [year, month] = d.split('-');
  if (!year || !month) {
    throw new RangeError(`Invalid LocalDate: ${d}`);
  }
  return `${year}-${month}`;
}

export function monthsBetween(from: YearMonth, to: YearMonth): number {
  const [fromYear, fromMonth] = parseYearMonth(from);
  const [toYear, toMonth] = parseYearMonth(to);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}
