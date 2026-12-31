import {
  endOfDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from 'date-fns';
import { z } from 'zod';

export const datePresetSchema = z.enum(['today', 'week', 'month', 'year']);

export type DatePreset = z.infer<typeof datePresetSchema>;

export function getPresetDateRange(
  preset: DatePreset,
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
  }
}
