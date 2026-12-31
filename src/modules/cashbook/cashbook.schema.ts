import { z } from 'zod';

import { datePresetSchema } from '../../common/utils/dateRange.utils';
import { positivePaisaSchema } from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { paymentMethodSchema } from '../parties/parties.schema';

export const cashbookQuerySchema = paginationQuerySchema.extend({
  preset: datePresetSchema.default('today'),
  typeFilter: z.enum(['all', 'in', 'out']).default('all'),
  method: z
    .enum(['all', 'cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'])
    .default('all'),
});

export const createCashbookEntrySchema = z
  .object({
    entryType: z.enum(['CASH_IN', 'CASH_OUT', 'OPENING']),
    paymentMethod: paymentMethodSchema.default('cash'),
    amountPaisa: positivePaisaSchema,
    categoryLabel: z.string().trim().min(1).max(100),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export type CashbookQueryInput = z.infer<typeof cashbookQuerySchema>;
export type CreateCashbookEntryInput = z.infer<typeof createCashbookEntrySchema>;
