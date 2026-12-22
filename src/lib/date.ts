// All day keys are LOCAL calendar dates (YYYY-MM-DD), because "today's sales"
// means the stall's day, not a UTC day.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number) => String(n).padStart(2, '0');

export function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isDayKey(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function parseDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(key: string, n: number): string {
  const d = parseDay(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

export function formatDay(key: string): string {
  const d = parseDay(key);
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export type PeriodMode = 'day' | 'week' | 'month';

export interface PeriodRange {
  from: string;
  to: string;
  label: string;
}

/** Inclusive day range for the period containing `anchor`. Weeks run Mon-Sun. */
export function periodRange(mode: PeriodMode, anchor: string): PeriodRange {
  const d = parseDay(anchor);
  if (mode === 'day') {
    return { from: anchor, to: anchor, label: formatDay(anchor) };
  }
  if (mode === 'week') {
    const from = addDays(anchor, -((d.getDay() + 6) % 7));
    const to = addDays(from, 6);
    const a = parseDay(from);
    const b = parseDay(to);
    const left = a.getMonth() === b.getMonth() ? `${a.getDate()}` : `${a.getDate()} ${MONTHS[a.getMonth()]}`;
    return { from, to, label: `${left} – ${b.getDate()} ${MONTHS[b.getMonth()]}` };
  }
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return {
    from: dayKey(first),
    to: dayKey(last),
    label: `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`,
  };
}

/** Move the anchor one period back (-1) or forward (+1). */
export function shiftPeriod(mode: PeriodMode, anchor: string, dir: -1 | 1): string {
  if (mode === 'day') return addDays(anchor, dir);
  if (mode === 'week') return addDays(anchor, 7 * dir);
  const d = parseDay(anchor);
  return dayKey(new Date(d.getFullYear(), d.getMonth() + dir, 1));
}

export function daysInRange(from: string, to: string): string[] {
  const out: string[] = [];
  // Guard against a reversed range so this can never loop forever.
  for (let k = from; k <= to && out.length < 400; k = addDays(k, 1)) out.push(k);
  return out;
}

/** 0 -> "12am", 13 -> "1pm" */
export function hourLabel(h: number): string {
  const suffix = h < 12 ? 'am' : 'pm';
  const base = h % 12 === 0 ? 12 : h % 12;
  return `${base}${suffix}`;
}

/** "6:05 pm" */
export function formatTime(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${pad(d.getMinutes())} ${h < 12 ? 'am' : 'pm'}`;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${formatTime(ms)}`;
}
