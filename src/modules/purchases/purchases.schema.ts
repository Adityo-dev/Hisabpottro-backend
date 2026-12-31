import { z } from 'zod';

import {
  nonNegativePaisaSchema,
  positivePaisaSchema,
} from '../../common/utils/digits';
import { paymentMethodSchema } from '../parties/parties.schema';

export const purchaseLineInputSchema = z
  .object({
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    quantity: z.number().positive().max(100_000),
    usePack: z.boolean().default(false),
    unitCostPaisa: positivePaisaSchema,
    lineDiscountPaisa: nonNegativePaisaSchema.default(0),
    batchNumber: z.string().trim().max(64).nullable().optional(),
    expiryDate: z.string().datetime().nullable().optional(),
  })
  .strict();

export const createPurchaseSchema = z
  .object({
    supplierId: z.string().uuid(),
    lines: z.array(purchaseLineInputSchema).min(1).max(200),
    orderDiscountPaisa: nonNegativePaisaSchema.default(0),
    paidPaisa: nonNegativePaisaSchema,
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;
