import { addDays, diffDays, type LocalDate } from './dates';

export type Period = {
  start: LocalDate;
  end: LocalDate;
  length: number;
  nextPayday: LocalDate;
};

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function paydayInMonth(year: number, month1To12: number, startDay: number): LocalDate {
  const day = Math.min(startDay, daysInMonth(year, month1To12));
  const y = String(year).padStart(4, '0');
  const m = String(month1To12).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function periodFor(startDay: number, today: LocalDate): Period {
  const [yearStr, monthStr] = today.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);

  const paydayThisMonth = paydayInMonth(year, month, startDay);
  let start: LocalDate;
  let nextPayday: LocalDate;

  if (today >= paydayThisMonth) {
    start = paydayThisMonth;
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    nextPayday = paydayInMonth(nextYear, nextMonth, startDay);
  } else {
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    start = paydayInMonth(prevYear, prevMonth, startDay);
    nextPayday = paydayThisMonth;
  }

  const end = addDays(nextPayday, -1);
  const length = diffDays(start, end) + 1;
  return { start, end, length, nextPayday };
}

export function dayIndex(p: Period, today: LocalDate): number {
  return diffDays(p.start, today) + 1;
}

export function previousPeriod(p: Period, startDay: number): Period {
  return periodFor(startDay, addDays(p.start, -1));
}
