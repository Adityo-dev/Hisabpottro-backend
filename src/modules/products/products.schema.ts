import { z } from 'zod';

import {
  nonNegativePaisaSchema,
  normalizeDigitsToEnglish,
  positiveQuantitySchema,
} from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { isTrustedCloudinaryUrl } from '../../config/cloudinary';

export const productQuerySchema = paginationQuerySchema.extend({
  categoryId: z.string().uuid().optional(),
  brandId: z.string().uuid().optional(),
  status: z.enum(['active', 'archived']).optional(),
  stockFilter: z
    .enum([
      'all',
      'in_stock',
      'low_stock',
      'out_of_stock',
      'low',
      'out',
      'archived',
    ])
    .default('all'),
  sort: z
    .enum(['name_asc', 'price_asc', 'price_desc', 'stock_asc', 'newest'])
    .default('name_asc'),
});

export const createCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    parentId: z.string().uuid().nullable().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export const updateCategorySchema = createCategorySchema.partial().strict();

export const createBrandSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
  })
  .strict();

export const updateBrandSchema = createBrandSchema.strict();

export const createProductSchema = z
  .object({
    categoryId: z.string().uuid(),
    brandId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(200),
    sku: z.string().trim().min(1).max(64),
    barcode: z
      .string()
      .trim()
      .max(64)
      .transform(normalizeDigitsToEnglish)
      .nullable()
      .optional(),
    baseUnit: z.string().trim().min(1).max(32),
    packUnit: z.string().trim().max(32).nullable().optional(),
    packConversionFactor: z.number().positive().max(100_000).default(1),
    purchasePricePaisa: nonNegativePaisaSchema,
    sellingPricePaisa: nonNegativePaisaSchema,
    wholesalePricePaisa: nonNegativePaisaSchema,
    minStock: z.number().min(0).max(1_000_000).default(0),
    trackExpiry: z.boolean().default(false),
    openingStock: z.number().min(0).max(1_000_000).default(0),
    batchNumber: z.string().trim().max(64).nullable().optional(),
    expiryDate: z.string().trim().max(40).nullable().optional(),
    imageUrl: z
      .string()
      .url()
      .max(500)
      .refine(isTrustedCloudinaryUrl, {
        error: () => 'শুধুমাত্র অনুমোদিত Cloudinary ইমেজ URL গ্রহণযোগ্য',
      })
      .nullable()
      .optional(),
    imagePublicId: z.string().trim().max(255).nullable().optional(),
  })
  .strict();

export const updateProductSchema = createProductSchema
  .omit({ openingStock: true, batchNumber: true, expiryDate: true })
  .partial()
  .extend({
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict();

export const createVariantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    sku: z.string().trim().min(1).max(64),
    barcode: z.string().trim().max(64).nullable().optional(),
    size: z.string().trim().max(64).nullable().optional(),
    color: z.string().trim().max(64).nullable().optional(),
    weight: z.string().trim().max(64).nullable().optional(),
    packaging: z.string().trim().max(64).nullable().optional(),
    purchasePricePaisa: nonNegativePaisaSchema,
    sellingPricePaisa: nonNegativePaisaSchema,
    wholesalePricePaisa: nonNegativePaisaSchema,
  })
  .strict();

export const bulkPriceUpdateSchema = z
  .object({
    productIds: z.array(z.string().uuid()).min(1).max(200),
    targetField: z
      .enum([
        'selling_and_wholesale',
        'selling_price_paisa',
        'wholesale_price_paisa',
        'purchase_price_paisa',
      ])
      .default('selling_and_wholesale'),
    mode: z.enum(['percent', 'fixed_paisa']),
    delta: z.number().min(-90).max(2_000_000_000),
  })
  .strict();

export const bulkArchiveSchema = z
  .object({
    productIds: z.array(z.string().uuid()).min(1).max(200),
    archived: z.boolean().default(true),
  })
  .strict();

export const csvImportSchema = z
  .object({
    rows: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          sku: z.string().trim().min(1).max(64),
          barcode: z.string().trim().max(64).nullable().optional(),
          categoryName: z.string().trim().min(1).max(120),
          brandName: z.string().trim().max(120).nullable().optional(),
          baseUnit: z.string().trim().min(1).max(32).default('পিস'),
          purchasePricePaisa: nonNegativePaisaSchema,
          sellingPricePaisa: nonNegativePaisaSchema,
          wholesalePricePaisa: nonNegativePaisaSchema.optional(),
          openingStock: positiveQuantitySchema.or(z.literal(0)).default(0),
          minStock: z.number().min(0).max(1_000_000).default(0),
        })
      )
      .min(1)
      .max(500),
  })
  .strict();

export type ProductQueryInput = z.infer<typeof productQuerySchema>;
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateBrandInput = z.infer<typeof createBrandSchema>;
export type UpdateBrandInput = z.infer<typeof updateBrandSchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type CreateVariantInput = z.infer<typeof createVariantSchema>;
export type BulkPriceUpdateInput = z.infer<typeof bulkPriceUpdateSchema>;
export type BulkArchiveInput = z.infer<typeof bulkArchiveSchema>;
export type CsvImportInput = z.infer<typeof csvImportSchema>;
