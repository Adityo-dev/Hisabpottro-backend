import { z } from 'zod';

import { paginationQuerySchema } from '../../common/utils/pagination';

export const stockMovementQuerySchema = paginationQuerySchema.extend({
  productId: z.string().uuid().optional(),
});

export const stockAdjustmentSchema = z
  .object({
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    direction: z.enum(['in', 'out']),
    quantity: z.number().positive().max(1_000_000),
    note: z.string().trim().min(2).max(250),
  })
  .strict();

export type StockMovementQueryInput = z.infer<typeof stockMovementQuerySchema>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentSchema>;
