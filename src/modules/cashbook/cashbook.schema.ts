import { z } from 'zod';

import { positivePaisaSchema } from '../../common/utils/digits';
import { paymentMethodSchema } from '../parties/parties.schema';

export const createCashbookEntrySchema = z
  .object({
    entryType: z.enum(['CASH_IN', 'CASH_OUT', 'OPENING']),
    paymentMethod: paymentMethodSchema.default('cash'),
    amountPaisa: positivePaisaSchema,
    categoryLabel: z.string().trim().min(1).max(100),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export type CreateCashbookEntryInput = z.infer<typeof createCashbookEntrySchema>;
