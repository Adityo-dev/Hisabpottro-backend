import { z } from 'zod';

import {
  nonNegativePaisaSchema,
  positivePaisaSchema,
} from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { paymentMethodSchema } from '../parties/parties.schema';

export const purchasesQuerySchema = paginationQuerySchema.extend({
  paymentStatus: z.enum(['paid', 'partial', 'due']).optional(),
  status: z.enum(['completed', 'returned', 'partial_return', 'void']).optional(),
  filter: z.enum(['all', 'paid', 'partial', 'due', 'returned']).optional(),
});

export const purchasePaymentLineSchema = z
  .object({
    method: paymentMethodSchema,
    amountPaisa: nonNegativePaisaSchema,
  })
  .strict();

export const purchaseLineInputSchema = z
  .object({
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    quantity: z.number().positive().max(100_000),
    usePack: z.boolean().default(false),
    unitCostPaisa: positivePaisaSchema,
    lineDiscountPaisa: nonNegativePaisaSchema.default(0),
    batchNumber: z.string().trim().max(64).nullable().optional(),
    expiryDate: z.string().trim().max(40).nullable().optional(),
  })
  .strict();

export const createPurchaseSchema = z
  .object({
    supplierId: z.string().uuid(),
    lines: z.array(purchaseLineInputSchema).min(1).max(200),
    orderDiscountMode: z.enum(['fixed', 'percent']).optional(),
    orderDiscountValue: z.number().min(0).max(2_000_000_000).optional(),
    orderDiscountPaisa: nonNegativePaisaSchema.default(0),
    taxRatePercent: z.number().min(0).max(100).default(0),
    paidPaisa: nonNegativePaisaSchema.default(0),
    method: paymentMethodSchema.default('cash'),
    payments: z.array(purchasePaymentLineSchema).max(20).optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const payPurchaseDueSchema = z
  .object({
    method: paymentMethodSchema.default('cash'),
    amountPaisa: positivePaisaSchema,
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const purchaseReturnSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            purchaseItemId: z.string().uuid(),
            returnQuantity: z.number().positive().max(100_000),
          })
          .strict()
      )
      .min(1)
      .max(200),
    refundReceivedPaisa: nonNegativePaisaSchema.default(0),
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export type PurchasesQueryInput = z.infer<typeof purchasesQuerySchema>;
export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;
export type PayPurchaseDueInput = z.infer<typeof payPurchaseDueSchema>;
export type PurchaseReturnInput = z.infer<typeof purchaseReturnSchema>;
