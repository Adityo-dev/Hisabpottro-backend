import { z } from 'zod';

import {
  nonNegativePaisaSchema,
  phoneSchema,
  positivePaisaSchema,
} from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';

const booleanQueryParam = z
  .enum(['true', 'false'])
  .transform((val) => val === 'true')
  .optional();

export const customerListQuerySchema = paginationQuerySchema.extend({
  dueOnly: booleanQueryParam,
});

export const supplierListQuerySchema = paginationQuerySchema.extend({
  payableOnly: booleanQueryParam,
});

export const paymentMethodSchema = z.enum([
  'cash',
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'card',
  'other',
]);

export const createCustomerSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    phone: phoneSchema,
    address: z.string().trim().max(300).default(''),
    notes: z.string().trim().max(500).nullable().optional(),
    openingDuePaisa: nonNegativePaisaSchema.default(0),
  })
  .strict();

export const updateCustomerSchema = createCustomerSchema
  .omit({ openingDuePaisa: true })
  .partial()
  .strict();

export const customerKhataEntrySchema = z
  .object({
    mode: z.enum(['due', 'collection']),
    amountPaisa: positivePaisaSchema,
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const createSupplierSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    companyName: z.string().trim().min(1).max(160),
    phone: phoneSchema,
    address: z.string().trim().max(300).default(''),
    notes: z.string().trim().max(500).nullable().optional(),
    openingPayablePaisa: nonNegativePaisaSchema.default(0),
  })
  .strict();

export const updateSupplierSchema = createSupplierSchema
  .omit({ openingPayablePaisa: true })
  .partial()
  .strict();

export const supplierPaymentSchema = z
  .object({
    amountPaisa: positivePaisaSchema,
    method: paymentMethodSchema.default('cash'),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
export type SupplierListQuery = z.infer<typeof supplierListQuerySchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type CustomerKhataEntryInput = z.infer<typeof customerKhataEntrySchema>;
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type SupplierPaymentInput = z.infer<typeof supplierPaymentSchema>;
