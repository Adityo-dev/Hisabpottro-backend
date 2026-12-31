import { Decimal } from 'decimal.js';

import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { roundToPaisa } from '../../common/utils/calculations/sales.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { destroyCloudinaryAsset } from '../../config/cloudinary';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import type {
  BulkArchiveInput,
  BulkPriceUpdateInput,
  CreateBrandInput,
  CreateCategoryInput,
  CreateProductInput,
  CreateVariantInput,
  CsvImportInput,
  ProductQueryInput,
  UpdateBrandInput,
  UpdateCategoryInput,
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

function parseOptionalExpiryDate(raw?: string | null): Date | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const trimmed = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00.000Z`
    : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function applyPriceDelta(
  currentPaisa: number,
  mode: 'percent' | 'fixed_paisa',
  delta: number
): number {
  if (mode === 'percent') {
    return Math.max(
      0,
      roundToPaisa(new Decimal(currentPaisa).mul(1 + delta / 100))
    );
  }
  return Math.max(0, currentPaisa + Math.round(delta));
}

export const productsService = {
  async listCategories(shopId: string) {
    const categories = await prisma.category.findMany({
      where: { shopId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        parent: { select: { name: true } },
        _count: {
          select: {
            products: { where: { deletedAt: null } },
          },
        },
      },
    });
    return categories.map((cat) => ({
      id: cat.id,
      shopId: cat.shopId,
      name: cat.name,
      parentId: cat.parentId,
      parentName: cat.parent?.name ?? null,
      sortOrder: cat.sortOrder,
      productCount: cat._count.products,
      createdAt: cat.createdAt,
      updatedAt: cat.updatedAt,
      deletedAt: cat.deletedAt,
    }));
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
      return { ...cat, parentName: null, productCount: 0 };
    });
  },

  async updateCategory(
    shopId: string,
    actorUserId: string,
    id: string,
    input: UpdateCategoryInput
  ) {
    const existing = await prisma.category.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('ক্যাটাগরি পাওয়া যায়নি');
    }
    return prisma.$transaction(async (tx) => {
      const updated = await tx.category.update({
        where: { id },
        data: input,
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CATEGORY_UPDATED',
        entityType: 'category',
        entityId: id,
      });
      return updated;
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
    const brands = await prisma.brand.findMany({
      where: { shopId, deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: {
            products: { where: { deletedAt: null } },
          },
        },
      },
    });
    return brands.map((b) => ({
      id: b.id,
      shopId: b.shopId,
      name: b.name,
      productCount: b._count.products,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      deletedAt: b.deletedAt,
    }));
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
      return { ...brand, productCount: 0 };
    });
  },

  async updateBrand(
    shopId: string,
    actorUserId: string,
    id: string,
    input: UpdateBrandInput
  ) {
    const existing = await prisma.brand.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('ব্র্যান্ড পাওয়া যায়নি');
    }
    return prisma.$transaction(async (tx) => {
      const updated = await tx.brand.update({
        where: { id },
        data: { name: input.name },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BRAND_UPDATED',
        entityType: 'brand',
        entityId: id,
      });
      return updated;
    });
  },

  async deleteBrand(shopId: string, actorUserId: string, id: string) {
    const existing = await prisma.brand.findFirst({
      where: { id, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('ব্র্যান্ড পাওয়া যায়নি');
    }
    const usedCount = await prisma.product.count({
      where: { shopId, brandId: id, deletedAt: null },
    });
    if (usedCount > 0) {
      throw AppError.conflict('এই ব্র্যান্ডে সক্রিয় পণ্য রয়েছে — তাই মোছা যাবে না');
    }
    await prisma.$transaction(async (tx) => {
      await tx.brand.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BRAND_DELETED',
        entityType: 'brand',
        entityId: id,
      });
    });
  },

  async listProducts(shopId: string, query: ProductQueryInput) {
    const effectiveStatus =
      query.stockFilter === 'archived'
        ? 'archived'
        : (query.status ?? 'active');

    const where = {
      shopId,
      deletedAt: null,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.brandId ? { brandId: query.brandId } : {}),
      status: effectiveStatus,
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
        _count: {
          select: {
            variants: { where: { deletedAt: null } },
          },
        },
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
          variantCount: p._count.variants,
        };
      })
      .filter((p) => {
        if (query.stockFilter === 'out_of_stock' || query.stockFilter === 'out') {
          return p.currentStock <= 0;
        }
        if (query.stockFilter === 'low_stock' || query.stockFilter === 'low') {
          return p.currentStock > 0 && p.currentStock <= p.minStock;
        }
        if (query.stockFilter === 'in_stock') {
          return p.currentStock > p.minStock;
        }
        return true;
      });

    enriched.sort((a, b) => {
      switch (query.sort) {
        case 'price_asc':
          return a.sellingPricePaisa - b.sellingPricePaisa || a.name.localeCompare(b.name, 'bn');
        case 'price_desc':
          return b.sellingPricePaisa - a.sellingPricePaisa || a.name.localeCompare(b.name, 'bn');
        case 'stock_asc':
          return a.currentStock - b.currentStock || a.name.localeCompare(b.name, 'bn');
        case 'newest':
          return b.createdAt.getTime() - a.createdAt.getTime() || a.name.localeCompare(b.name, 'bn');
        case 'name_asc':
        default:
          return a.name.localeCompare(b.name, 'bn');
      }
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

    const [stockMap, recentMovements] = await Promise.all([
      getProductStockMap(shopId, [product.id]),
      prisma.stockMovement.findMany({
        where: { shopId, productId: product.id, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    return {
      ...product,
      packConversionFactor: Number(product.packConversionFactor),
      minStock: Number(product.minStock),
      currentStock: stockMap.get(product.id) ?? 0,
      variantCount: product.variants.length,
      recentMovements: recentMovements.map((m) => ({
        ...m,
        quantityDelta: Number(m.quantityDelta),
      })),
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

    const existingSku = await prisma.product.findFirst({
      where: { shopId, sku: input.sku },
      select: { id: true },
    });
    if (existingSku) {
      throw AppError.conflict('এই SKU কোডে ইতিমধ্যে একটি পণ্য রয়েছে');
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
            batchNumber: input.batchNumber ?? null,
            expiryDate: parseOptionalExpiryDate(input.expiryDate),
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

  async deleteVariant(shopId: string, actorUserId: string, variantId: string) {
    const existing = await prisma.productVariant.findFirst({
      where: {
        id: variantId,
        deletedAt: null,
        product: { shopId, deletedAt: null },
      },
    });
    if (!existing) {
      throw AppError.notFound('ভ্যারিয়েন্ট পাওয়া যায়নি');
    }

    await prisma.$transaction(async (tx) => {
      await tx.productVariant.update({
        where: { id: variantId },
        data: { deletedAt: new Date() },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PRODUCT_VARIANT_DELETED',
        entityType: 'product_variant',
        entityId: variantId,
      });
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
        const updateData: {
          sellingPricePaisa?: number;
          wholesalePricePaisa?: number;
          purchasePricePaisa?: number;
        } = {};

        if (
          input.targetField === 'selling_and_wholesale' ||
          input.targetField === 'selling_price_paisa'
        ) {
          updateData.sellingPricePaisa = applyPriceDelta(
            product.sellingPricePaisa,
            input.mode,
            input.delta
          );
        }
        if (
          input.targetField === 'selling_and_wholesale' ||
          input.targetField === 'wholesale_price_paisa'
        ) {
          updateData.wholesalePricePaisa = applyPriceDelta(
            product.wholesalePricePaisa,
            input.mode,
            input.delta
          );
        }
        if (input.targetField === 'purchase_price_paisa') {
          updateData.purchasePricePaisa = applyPriceDelta(
            product.purchasePricePaisa,
            input.mode,
            input.delta
          );
        }

        await tx.product.update({
          where: { id: product.id },
          data: updateData,
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BULK_PRICE_UPDATED',
        entityType: 'product',
        metadata: {
          count: products.length,
          targetField: input.targetField,
          mode: input.mode,
          delta: input.delta,
        },
      });
    });

    return { updatedCount: products.length };
  },

  async bulkArchive(
    shopId: string,
    actorUserId: string,
    input: BulkArchiveInput
  ) {
    const nextStatus = input.archived ? 'archived' : 'active';
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.updateMany({
        where: { shopId, id: { in: input.productIds }, deletedAt: null },
        data: { status: nextStatus },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'BULK_ARCHIVE_UPDATED',
        entityType: 'product',
        metadata: { count: updated.count, archived: input.archived },
      });
      return updated;
    });
    return { updatedCount: result.count };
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
            minStock: row.minStock,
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
