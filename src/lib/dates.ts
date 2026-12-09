export type LocalDate = string;

const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'] as const;
const MS_PER_DAY = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseLocalDate(d: LocalDate): [number, number, number] {
  const parts = d.split('-');
  if (parts.length !== 3) {
    throw new RangeError(`Invalid LocalDate: ${d}`);
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new RangeError(`Invalid LocalDate: ${d}`);
  }
  return [year, month, day];
}

function toUtcMs(d: LocalDate): number {
  const [year, month, day] = parseLocalDate(d);
  return Date.UTC(year, month - 1, day);
}

export function todayIn(timeZone: string, now: Date = new Date()): LocalDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error(`Unable to format date in timezone ${timeZone}`);
  }
  return `${year}-${month}-${day}`;
}

export function addDays(d: LocalDate, n: number): LocalDate {
  const [year, month, day] = parseLocalDate(d);
  // Use UTC calendar arithmetic so browser local timezone and DST never shift the date.
  const utc = new Date(Date.UTC(year, month - 1, day + n));
  const y = String(utc.getUTCFullYear()).padStart(4, '0');
  return `${y}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}

export function diffDays(a: LocalDate, b: LocalDate): number {
  return (toUtcMs(b) - toUtcMs(a)) / MS_PER_DAY;
}

export function dayName(d: LocalDate): string {
  const utc = new Date(toUtcMs(d));
  return DAYS[utc.getUTCDay()];
}

export function formatDateShort(d: LocalDate): string {
  const [, month, day] = parseLocalDate(d);
  return `${day} ${MONTHS[month - 1]}`;
}

export function formatDateLong(d: LocalDate): string {
  const [year] = parseLocalDate(d);
  return `${dayName(d)}, ${formatDateShort(d)} ${year}`;
}

export function formatDecimal(x: number, digits = 1): string {
  return x.toFixed(digits).replace('.', ',');
}

export function formatTime(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));

  const hour = parts.find((p) => p.type === 'hour')?.value;
  const minute = parts.find((p) => p.type === 'minute')?.value;
  if (!hour || !minute) {
    throw new Error(`Unable to format time in timezone ${timeZone}`);
  }
  return `${hour}.${minute}`;
}
