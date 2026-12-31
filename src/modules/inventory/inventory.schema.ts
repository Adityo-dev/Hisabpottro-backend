import { z } from 'zod';

import { paginationQuerySchema } from '../../common/utils/pagination';

export const stockMovementQuerySchema = paginationQuerySchema.extend({
  productId: z.string().uuid().optional(),
  movementFilter: z
    .enum([
      'all',
      'OPENING',
      'PURCHASE',
      'SALE',
      'ADJUSTMENT',
      'TRANSFER',
      'RETURN',
    ])
    .default('all'),
});

export const stockAdjustmentSchema = z
  .object({
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    direction: z.enum(['in', 'out']),
    unitMode: z.enum(['base', 'pack']).default('base'),
    quantity: z.number().positive().max(1_000_000),
    unitCostPaisa: z.number().int().min(0).max(2_000_000_000).optional(),
    batchNumber: z.string().trim().max(64).nullable().optional(),
    expiryDate: z.string().trim().max(40).nullable().optional(),
    note: z.string().trim().min(2).max(250),
  })
  .strict();

export const stockTransferSchema = z
  .object({
    productId: z.string().uuid(),
    targetLocationLabel: z.string().trim().min(1).max(160),
    unitMode: z.enum(['base', 'pack']).default('base'),
    quantity: z.number().positive().max(1_000_000),
    note: z.string().trim().max(200).optional().default(''),
  })
  .strict();

export type StockMovementQueryInput = z.infer<typeof stockMovementQuerySchema>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentSchema>;
export type StockTransferInput = z.infer<typeof stockTransferSchema>;
