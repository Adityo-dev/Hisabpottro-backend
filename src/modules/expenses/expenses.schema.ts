import { z } from 'zod';

import { positivePaisaSchema } from '../../common/utils/digits';
import { paymentMethodSchema } from '../parties/parties.schema';

export const createExpenseCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
  })
  .strict();

export const createExpenseSchema = z
  .object({
    categoryId: z.string().uuid(),
    title: z.string().trim().min(1).max(180),
    amountPaisa: positivePaisaSchema,
    paymentMethod: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).nullable().optional(),
    spentAt: z.string().datetime().optional(),
  })
  .strict();

export const updateExpenseSchema = createExpenseSchema.partial().strict();

export type CreateExpenseCategoryInput = z.infer<typeof createExpenseCategorySchema>;
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
