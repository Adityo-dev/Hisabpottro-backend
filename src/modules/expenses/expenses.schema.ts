import { z } from 'zod';

import { datePresetSchema } from '../../common/utils/dateRange.utils';
import { positivePaisaSchema } from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { paymentMethodSchema } from '../parties/parties.schema';

export const expenseCategoriesQuerySchema = z.object({
  preset: datePresetSchema.optional(),
});

export const expensesQuerySchema = paginationQuerySchema.extend({
  preset: datePresetSchema.optional(),
  categoryId: z.string().uuid().optional(),
});

export const expensesOverviewQuerySchema = z.object({
  preset: datePresetSchema.default('month'),
  categoryId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
});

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
    spentAt: z.string().trim().max(40).optional(),
  })
  .strict();

export const updateExpenseSchema = createExpenseSchema.partial().strict();

export type ExpenseCategoriesQueryInput = z.infer<
  typeof expenseCategoriesQuerySchema
>;
export type ExpensesQueryInput = z.infer<typeof expensesQuerySchema>;
export type ExpensesOverviewQueryInput = z.infer<
  typeof expensesOverviewQuerySchema
>;
export type CreateExpenseCategoryInput = z.infer<
  typeof createExpenseCategorySchema
>;
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
