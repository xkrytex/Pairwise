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

export function resolvePeriod(
  startDay: number,
  closes: LocalDate[],
  today: LocalDate,
): Period {
  const base = periodFor(startDay, today);
  let latestClose: LocalDate | null = null;
  for (const closeDate of closes) {
    if (
      closeDate <= today &&
      (latestClose === null || closeDate > latestClose)
    ) {
      latestClose = closeDate;
    }
  }
  if (latestClose === null) {
    return base;
  }

  const covered = periodFor(startDay, latestClose);
  // Early closes span through the end of the payday cycle that starts on or after the close date.
  const nextCycleRef =
    latestClose === covered.start ? latestClose : covered.nextPayday;
  const end = periodFor(startDay, nextCycleRef).end;
  if (today <= end) {
    return {
      start: latestClose,
      end,
      length: diffDays(latestClose, end) + 1,
      nextPayday: addDays(end, 1),
    };
  }
  return base;
}

export function resolvePreviousPeriod(
  startDay: number,
  closes: LocalDate[],
  p: Period,
): Period {
  const prevEnd = addDays(p.start, -1);
  const prev = resolvePeriod(startDay, closes, prevEnd);
  if (prev.end >= p.start) {
    return {
      start: prev.start,
      end: prevEnd,
      length: diffDays(prev.start, prevEnd) + 1,
      nextPayday: addDays(prevEnd, 1),
    };
  }
  return prev;
}

export function billDueDate(dayOfMonth: number, p: Period): LocalDate | null {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    return null;
  }
  const [startYearStr, startMonthStr] = p.start.split('-');
  const [endYearStr, endMonthStr] = p.end.split('-');
  let year = Number(startYearStr);
  let month = Number(startMonthStr);
  const endYear = Number(endYearStr);
  const endMonth = Number(endMonthStr);

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const candidate = paydayInMonth(year, month, dayOfMonth);
    if (candidate >= p.start && candidate <= p.end) {
      return candidate;
    }
    if (month === 12) {
      year += 1;
      month = 1;
    } else {
      month += 1;
    }
  }
  return null;
}

export function earlySalaryDays(today: LocalDate, p: Period): number | null {
  const days = diffDays(today, p.nextPayday);
  return days >= 1 && days <= 5 ? days : null;
}
