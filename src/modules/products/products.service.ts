import { Decimal } from 'decimal.js';

import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { roundToPaisa } from '../../common/utils/calculations/sales.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { destroyCloudinaryAsset } from '../../config/cloudinary';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import type {
  BulkPriceUpdateInput,
  CreateBrandInput,
  CreateCategoryInput,
  CreateProductInput,
  CreateVariantInput,
  CsvImportInput,
  ProductQueryInput,
  UpdateProductInput,
} from './products.schema';

async function getProductStockMap(
  shopId: string,
  productIds?: readonly string[]
): Promise<Map<string, number>> {
  const rows = await prisma.stockMovement.groupBy({
    by: ['productId'],
    where: {
      shopId,
      deletedAt: null,
      ...(productIds ? { productId: { in: [...productIds] } } : {}),
    },
    _sum: { quantityDelta: true },
  });

  const stockMap = new Map<string, number>();
  for (const row of rows) {
    stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
  }
  return stockMap;
}

export const productsService = {
  async listCategories(shopId: string) {
    return prisma.category.findMany({
      where: { shopId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  },

  async createCategory(
    shopId: string,
    actorUserId: string,
    input: CreateCategoryInput
  ) {
    return prisma.$transaction(async (tx) => {
      const cat = await tx.category.create({
        data: {
          shopId,
          name: input.name,
          parentId: input.parentId ?? null,
          sortOrder: input.sortOrder ?? 0,
        },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CATEGORY_CREATED',
        entityType: 'category',
        entityId: cat.id,
      });
      return cat;
    });
  },

  async deleteCategory(shopId: string, actorUserId: string, id: string) {
    const existing = await prisma.category.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('ক্যাটাগরি পাওয়া যায়নি');
    }
    const usedCount = await prisma.product.count({
      where: { shopId, categoryId: id, deletedAt: null },
    });
    if (usedCount > 0) {
      throw AppError.conflict('এই ক্যাটাগরিতে সক্রিয় পণ্য রয়েছে — তাই মোছা যাবে না');
    }
    await prisma.$transaction(async (tx) => {
      await tx.category.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CATEGORY_DELETED',
        entityType: 'category',
        entityId: id,
      });
    });
  },

  async listBrands(shopId: string) {
    return prisma.brand.findMany({
      where: { shopId, deletedAt: null },
      orderBy: { name: 'asc' },
    });
  },

  async createBrand(shopId: string, actorUserId: string, input: CreateBrandInput) {
    return prisma.$transaction(async (tx) => {
      const brand = await tx.brand.create({
        data: { shopId, name: input.name },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BRAND_CREATED',
        entityType: 'brand',
        entityId: brand.id,
      });
      return brand;
    });
  },

  async listProducts(shopId: string, query: ProductQueryInput) {
    const where = {
      shopId,
      deletedAt: null,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.brandId ? { brandId: query.brandId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' as const } },
              { sku: { contains: query.search, mode: 'insensitive' as const } },
              { barcode: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const allMatched = await prisma.product.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        category: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
      },
    });

    const stockMap = await getProductStockMap(
      shopId,
      allMatched.map((p) => p.id)
    );

    const enriched = allMatched
      .map((p) => {
        const currentStock = stockMap.get(p.id) ?? 0;
        return {
          ...p,
          packConversionFactor: Number(p.packConversionFactor),
          minStock: Number(p.minStock),
          currentStock,
        };
      })
      .filter((p) => {
        if (query.stockFilter === 'out_of_stock') return p.currentStock <= 0;
        if (query.stockFilter === 'low_stock')
          return p.currentStock > 0 && p.currentStock <= p.minStock;
        if (query.stockFilter === 'in_stock') return p.currentStock > p.minStock;
        return true;
      });

    const start = (query.page - 1) * query.limit;
    const paged = enriched.slice(start, start + query.limit);

    return {
      items: paged,
      meta: buildPaginationMeta(query.page, query.limit, enriched.length),
    };
  },

  async getProductById(shopId: string, id: string) {
    const product = await prisma.product.findFirst({
      where: { id, shopId, deletedAt: null },
      include: {
        category: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        variants: { where: { deletedAt: null }, orderBy: { name: 'asc' } },
      },
    });
    if (!product) {
      throw AppError.notFound('পণ্য পাওয়া যায়নি');
    }

    const stockMap = await getProductStockMap(shopId, [product.id]);
    return {
      ...product,
      packConversionFactor: Number(product.packConversionFactor),
      minStock: Number(product.minStock),
      currentStock: stockMap.get(product.id) ?? 0,
    };
  },

  async createProduct(
    shopId: string,
    actorUserId: string,
    input: CreateProductInput,
    ipAddress?: string
  ) {
    const category = await prisma.category.findFirst({
      where: { id: input.categoryId, shopId, deletedAt: null },
    });
    if (!category) {
      throw AppError.badRequest('সঠিক ক্যাটাগরি নির্বাচন করুন');
    }

    if (input.brandId) {
      const brand = await prisma.brand.findFirst({
        where: { id: input.brandId, shopId, deletedAt: null },
      });
      if (!brand) {
        throw AppError.badRequest('সঠিক ব্র্যান্ড নির্বাচন করুন');
      }
    }

    if (
      input.imagePublicId &&
      !input.imagePublicId.startsWith(`${env.CLOUDINARY_BASE_FOLDER}/${shopId}/`)
    ) {
      throw AppError.forbidden();
    }

    return prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          shopId,
          categoryId: input.categoryId,
          brandId: input.brandId ?? null,
          name: input.name,
          sku: input.sku,
          barcode: input.barcode ?? null,
          baseUnit: input.baseUnit,
          packUnit: input.packUnit ?? null,
          packConversionFactor: input.packConversionFactor,
          purchasePricePaisa: input.purchasePricePaisa,
          sellingPricePaisa: input.sellingPricePaisa,
          wholesalePricePaisa: input.wholesalePricePaisa,
          minStock: input.minStock,
          trackExpiry: input.trackExpiry,
          imageUrl: input.imageUrl ?? null,
          imagePublicId: input.imagePublicId ?? null,
        },
      });

      if (input.openingStock > 0) {
        await tx.stockMovement.create({
          data: {
            shopId,
            productId: product.id,
            movementType: 'OPENING',
            quantityDelta: input.openingStock,
            unitCostPaisa: input.purchasePricePaisa,
            referenceType: 'opening',
            referenceId: product.id,
            note: 'প্রারম্ভিক স্টক',
            createdBy: actorUserId,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: product.id,
        ipAddress,
      });

      return {
        ...product,
        packConversionFactor: Number(product.packConversionFactor),
        minStock: Number(product.minStock),
        currentStock: input.openingStock,
      };
    });
  },

  async updateProduct(
    shopId: string,
    actorUserId: string,
    id: string,
    input: UpdateProductInput,
    ipAddress?: string
  ) {
    const existing = await prisma.product.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('পণ্য পাওয়া যায়নি');
    }

    if (
      input.imagePublicId &&
      !input.imagePublicId.startsWith(`${env.CLOUDINARY_BASE_FOLDER}/${shopId}/`)
    ) {
      throw AppError.forbidden();
    }

    const updated = await prisma.$transaction(async (tx) => {
      const product = await tx.product.update({
        where: { id },
        data: input,
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PRODUCT_UPDATED',
        entityType: 'product',
        entityId: id,
        ipAddress,
      });
      return product;
    });

    if (
      existing.imagePublicId &&
      input.imagePublicId !== undefined &&
      input.imagePublicId !== existing.imagePublicId
    ) {
      await destroyCloudinaryAsset(existing.imagePublicId).catch(() => undefined);
    }

    return updated;
  },

  async deleteProduct(
    shopId: string,
    actorUserId: string,
    id: string,
    ipAddress?: string
  ) {
    const existing = await prisma.product.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('পণ্য পাওয়া যায়নি');
    }

    await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: { deletedAt: new Date(), status: 'archived' },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PRODUCT_DELETED',
        entityType: 'product',
        entityId: id,
        ipAddress,
      });
    });

    if (existing.imagePublicId) {
      await destroyCloudinaryAsset(existing.imagePublicId).catch(() => undefined);
    }
  },

  async addVariant(
    shopId: string,
    actorUserId: string,
    productId: string,
    input: CreateVariantInput
  ) {
    const product = await prisma.product.findFirst({
      where: { id: productId, shopId, deletedAt: null },
    });
    if (!product) {
      throw AppError.notFound('পণ্য পাওয়া যায়নি');
    }

    return prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.create({
        data: {
          productId,
          ...input,
        },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PRODUCT_VARIANT_CREATED',
        entityType: 'product_variant',
        entityId: variant.id,
      });
      return variant;
    });
  },

  async bulkUpdatePrice(
    shopId: string,
    actorUserId: string,
    input: BulkPriceUpdateInput
  ) {
    const products = await prisma.product.findMany({
      where: { shopId, id: { in: input.productIds }, deletedAt: null },
    });
    if (products.length === 0) {
      throw AppError.notFound('কোনো পণ্য পাওয়া যায়নি');
    }

    await prisma.$transaction(async (tx) => {
      for (const product of products) {
        const nextSelling =
          input.mode === 'percent'
            ? Math.max(
                0,
                roundToPaisa(
                  new Decimal(product.sellingPricePaisa).mul(1 + input.delta / 100)
                )
              )
            : Math.max(0, product.sellingPricePaisa + Math.round(input.delta));

        const nextWholesale =
          input.mode === 'percent'
            ? Math.max(
                0,
                roundToPaisa(
                  new Decimal(product.wholesalePricePaisa).mul(1 + input.delta / 100)
                )
              )
            : Math.max(0, product.wholesalePricePaisa + Math.round(input.delta));

        await tx.product.update({
          where: { id: product.id },
          data: {
            sellingPricePaisa: nextSelling,
            wholesalePricePaisa: nextWholesale,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BULK_PRICE_UPDATED',
        entityType: 'product',
        metadata: { count: products.length, mode: input.mode, delta: input.delta },
      });
    });

    return { updatedCount: products.length };
  },

  async importCsvRows(
    shopId: string,
    actorUserId: string,
    input: CsvImportInput
  ) {
    return prisma.$transaction(async (tx) => {
      let importedCount = 0;
      const categoryCache = new Map<string, string>();
      const brandCache = new Map<string, string>();

      for (const row of input.rows) {
        let categoryId = categoryCache.get(row.categoryName);
        if (!categoryId) {
          const existingCat = await tx.category.findFirst({
            where: { shopId, name: row.categoryName, deletedAt: null },
          });
          if (existingCat) {
            categoryId = existingCat.id;
          } else {
            const createdCat = await tx.category.create({
              data: { shopId, name: row.categoryName },
            });
            categoryId = createdCat.id;
          }
          categoryCache.set(row.categoryName, categoryId);
        }

        let brandId: string | null = null;
        if (row.brandName) {
          brandId = brandCache.get(row.brandName) ?? null;
          if (!brandId) {
            const existingBrand = await tx.brand.findFirst({
              where: { shopId, name: row.brandName, deletedAt: null },
            });
            if (existingBrand) {
              brandId = existingBrand.id;
            } else {
              const createdBrand = await tx.brand.create({
                data: { shopId, name: row.brandName },
              });
              brandId = createdBrand.id;
            }
            brandCache.set(row.brandName, brandId);
          }
        }

        const product = await tx.product.create({
          data: {
            shopId,
            categoryId,
            brandId,
            name: row.name,
            sku: row.sku,
            barcode: row.barcode ?? null,
            baseUnit: row.baseUnit,
            purchasePricePaisa: row.purchasePricePaisa,
            sellingPricePaisa: row.sellingPricePaisa,
            wholesalePricePaisa: row.wholesalePricePaisa ?? row.sellingPricePaisa,
          },
        });

        if (row.openingStock > 0) {
          await tx.stockMovement.create({
            data: {
              shopId,
              productId: product.id,
              movementType: 'OPENING',
              quantityDelta: row.openingStock,
              unitCostPaisa: row.purchasePricePaisa,
              referenceType: 'csv_import',
              referenceId: product.id,
              note: 'CSV আমদানি প্রারম্ভিক স্টক',
              createdBy: actorUserId,
            },
          });
        }
        importedCount += 1;
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CSV_PRODUCTS_IMPORTED',
        entityType: 'product',
        metadata: { importedCount },
      });

      return { importedCount };
    });
  },
};
