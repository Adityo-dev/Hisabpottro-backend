import { z } from 'zod';

import { datePresetSchema } from '../../common/utils/dateRange.utils';

const isoDateOrDateOnly = z
  .string()
  .trim()
  .refine(
    (val) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        return !Number.isNaN(Date.parse(`${val}T00:00:00.000Z`));
      }
      return !Number.isNaN(Date.parse(val));
    },
    { error: () => 'সঠিক তারিখ ফরম্যাট দিন (YYYY-MM-DD অথবা ISO)' }
  );

export const dashboardQuerySchema = z.object({
  preset: datePresetSchema.optional().default('today'),
});

export const reportsOverviewQuerySchema = z.object({
  preset: datePresetSchema.optional().default('month'),
});

export const profitLossQuerySchema = z
  .object({
    startDate: isoDateOrDateOnly.optional(),
    endDate: isoDateOrDateOnly.optional(),
  })
  .refine(
    (val) => {
      if (!val.startDate || !val.endDate) {
        return true;
      }
      return Date.parse(val.startDate) <= Date.parse(val.endDate);
    },
    { error: () => 'শুরুর তারিখ শেষের তারিখের চেয়ে বড় হতে পারবে না' }
  );

export type DashboardPreset = z.infer<typeof dashboardQuerySchema>['preset'];
export type DashboardQueryInput = z.infer<typeof dashboardQuerySchema>;
export type ReportsOverviewQueryInput = z.infer<
  typeof reportsOverviewQuerySchema
>;
export type ProfitLossQueryInput = z.infer<typeof profitLossQuerySchema>;
