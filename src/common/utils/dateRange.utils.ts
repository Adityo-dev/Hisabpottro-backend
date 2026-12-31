import {
  endOfDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from 'date-fns';
import { z } from 'zod';

export const datePresetSchema = z.enum(['today', 'week', 'month', 'year']);
export const extendedDatePresetSchema = z.enum([
  'today',
  'week',
  'month',
  'year',
  'all',
]);

export type DatePreset = z.infer<typeof datePresetSchema>;
export type ExtendedDatePreset = z.infer<typeof extendedDatePresetSchema>;

export function getPresetDateRange(
  preset: ExtendedDatePreset,
  now: Date = new Date()
): {
  readonly start: Date;
  readonly end: Date;
} {
  const end = endOfDay(now);
  switch (preset) {
    case 'today':
      return { start: startOfDay(now), end };
    case 'week':
      return { start: startOfWeek(now, { weekStartsOn: 6 }), end };
    case 'month':
      return { start: startOfMonth(now), end };
    case 'year':
      return { start: startOfYear(now), end };
    case 'all':
      return { start: new Date(0), end };
  }
}

export function parseDhakaDateBoundary(
  raw: string,
  boundary: 'start' | 'end'
): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const suffix = boundary === 'start' ? '00:00:00.000' : '23:59:59.999';
    const parsed = new Date(`${trimmed}T${suffix}+06:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return boundary === 'start' ? startOfDay(parsed) : endOfDay(parsed);
}

export function resolveDateRange(options: {
  readonly preset?: ExtendedDatePreset;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly now?: Date;
}): {
  readonly start: Date;
  readonly end: Date;
} {
  const now = options.now ?? new Date();
  const parsedStart = options.startDate
    ? parseDhakaDateBoundary(options.startDate, 'start')
    : null;
  const parsedEnd = options.endDate
    ? parseDhakaDateBoundary(options.endDate, 'end')
    : null;

  if (parsedStart || parsedEnd) {
    const start = parsedStart ?? startOfDay(parsedEnd ?? now);
    const end = parsedEnd ?? endOfDay(now);
    if (start.getTime() > end.getTime()) {
      return {
        start: startOfDay(end),
        end: endOfDay(start),
      };
    }
    return { start, end };
  }

  return getPresetDateRange(options.preset ?? 'today', now);
}

function formatUtcYmd(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface DhakaDateContext {
  readonly today: string;
  readonly yesterday: string;
  readonly weekStart: string;
  readonly currentMonthStart: string;
  readonly previousMonthStart: string;
  readonly previousMonthEnd: string;
  readonly currentYear: string;
}

export function getDhakaDateContext(now: Date = new Date()): DhakaDateContext {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const y = Number(parts.find((p) => p.type === 'year')?.value ?? '2026');
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const d = Number(parts.find((p) => p.type === 'day')?.value ?? '1');

  const todayUtc = new Date(Date.UTC(y, m - 1, d));
  const yesterdayUtc = new Date(Date.UTC(y, m - 1, d - 1));

  // Saturday (day 6) starts the retail week in Bangladesh.
  const dayOfWeek = todayUtc.getUTCDay();
  const daysSinceSaturday = (dayOfWeek + 1) % 7;
  const weekStartUtc = new Date(Date.UTC(y, m - 1, d - daysSinceSaturday));

  const currentMonthStartUtc = new Date(Date.UTC(y, m - 1, 1));
  const prevMonthStartUtc = new Date(Date.UTC(y, m - 2, 1));
  const prevMonthEndUtc = new Date(Date.UTC(y, m - 1, 0));

  return {
    today: formatUtcYmd(todayUtc),
    yesterday: formatUtcYmd(yesterdayUtc),
    weekStart: formatUtcYmd(weekStartUtc),
    currentMonthStart: formatUtcYmd(currentMonthStartUtc),
    previousMonthStart: formatUtcYmd(prevMonthStartUtc),
    previousMonthEnd: formatUtcYmd(prevMonthEndUtc),
    currentYear: String(y),
  };
}
