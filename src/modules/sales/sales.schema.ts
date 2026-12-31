import { z } from 'zod';

import { nonNegativePaisaSchema } from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { paymentMethodSchema } from '../parties/parties.schema';

export const salesQuerySchema = paginationQuerySchema.extend({
  paymentStatus: z.enum(['paid', 'partial', 'due']).optional(),
  status: z.enum(['completed', 'returned', 'partial_return', 'void']).optional(),
});

export const saleLineInputSchema = z
  .object({
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    quantity: z.number().positive().max(100_000),
    usePack: z.boolean().default(false),
    useWholesalePrice: z.boolean().default(false),
    lineDiscountPaisa: nonNegativePaisaSchema.default(0),
  })
  .strict();

export const createSaleSchema = z
  .object({
    customerId: z.string().uuid().nullable().optional(),
    lines: z.array(saleLineInputSchema).min(1).max(200),
    orderDiscountMode: z.enum(['fixed', 'percent']).default('fixed'),
    orderDiscountValue: z.number().min(0).max(2_000_000_000).default(0),
    taxRatePercent: z.number().min(0).max(50).optional(),
    paidPaisa: nonNegativePaisaSchema,
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export const saleReturnSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            saleItemId: z.string().uuid(),
            returnQuantity: z.number().positive().max(100_000),
          })
          .strict()
      )
      .min(1)
      .max(200),
    refundPaisa: nonNegativePaisaSchema.default(0),
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export type SalesQueryInput = z.infer<typeof salesQuerySchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type SaleReturnInput = z.infer<typeof saleReturnSchema>;
