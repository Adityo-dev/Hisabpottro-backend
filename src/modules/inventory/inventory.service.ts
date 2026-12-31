import { addDays, format } from 'date-fns';

import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  calculateStockValuePaisa,
  canFulfillStock,
  convertToBaseUnitQuantity,
} from '../../common/utils/calculations/inventory.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  StockAdjustmentInput,
  StockMovementQueryInput,
  StockTransferInput,
} from './inventory.schema';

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

export const inventoryService = {
  async getSummary(shopId: string) {
    const [products, grouped, positiveMovements] = await Promise.all([
      prisma.product.findMany({
        where: { shopId, deletedAt: null, status: 'active' },
        select: {
          id: true,
          name: true,
          sku: true,
          barcode: true,
          baseUnit: true,
          packUnit: true,
          packConversionFactor: true,
          minStock: true,
          trackExpiry: true,
          purchasePricePaisa: true,
          sellingPricePaisa: true,
          category: { select: { name: true } },
          brand: { select: { name: true } },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.stockMovement.groupBy({
        by: ['productId'],
        where: { shopId, deletedAt: null },
        _sum: { quantityDelta: true },
      }),
      prisma.stockMovement.findMany({
        where: {
          shopId,
          deletedAt: null,
          OR: [
            { expiryDate: { not: null }, quantityDelta: { gt: 0 } },
            { batchNumber: { not: null } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: {
          productId: true,
          expiryDate: true,
          batchNumber: true,
          quantityDelta: true,
        },
      }),
    ]);

    const stockMap = new Map<string, number>();
    for (const row of grouped) {
      stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
    }

    const nearestExpiryMap = new Map<string, string>();
    const latestBatchMap = new Map<string, string>();
    for (const mv of positiveMovements) {
      if (mv.batchNumber && !latestBatchMap.has(mv.productId)) {
        latestBatchMap.set(mv.productId, mv.batchNumber);
      }
      if (mv.expiryDate && Number(mv.quantityDelta) > 0) {
        const key = mv.expiryDate.toISOString();
        const prev = nearestExpiryMap.get(mv.productId);
        if (!prev || key < prev) {
          nearestExpiryMap.set(mv.productId, key);
        }
      }
    }

    const soonCutoffKey = format(addDays(new Date(), 45), 'yyyy-MM-dd');
    let totalCostValuePaisa = 0;
    let totalSellingValuePaisa = 0;
    let totalUnits = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let expiringSoonCount = 0;

    const items = products.map((p) => {
      const currentStock = stockMap.get(p.id) ?? 0;
      const minStock = Number(p.minStock);
      const nearestExpiryDate = nearestExpiryMap.get(p.id) ?? null;
      const nearestBatchNumber = latestBatchMap.get(p.id) ?? null;

      if (currentStock <= 0) outOfStockCount += 1;
      if (currentStock > 0 && currentStock <= minStock) lowStockCount += 1;
      if (
        p.trackExpiry &&
        nearestExpiryDate !== null &&
        nearestExpiryDate.slice(0, 10) <= soonCutoffKey
      ) {
        expiringSoonCount += 1;
      }

      const stockValueCostPaisa = calculateStockValuePaisa(
        currentStock,
        p.purchasePricePaisa
      );
      const stockValueSellingPaisa = calculateStockValuePaisa(
        currentStock,
        p.sellingPricePaisa
      );
      totalCostValuePaisa += stockValueCostPaisa;
      totalSellingValuePaisa += stockValueSellingPaisa;
      totalUnits += Math.max(0, currentStock);

      return {
        id: p.id,
        shopId,
        categoryName: p.category.name,
        brandName: p.brand?.name ?? null,
        name: p.name,
        sku: p.sku,
        barcode: p.barcode,
        baseUnit: p.baseUnit,
        packUnit: p.packUnit,
        packConversionFactor: Number(p.packConversionFactor),
        purchasePricePaisa: p.purchasePricePaisa,
        sellingPricePaisa: p.sellingPricePaisa,
        minStock,
        trackExpiry: p.trackExpiry,
        currentStock,
        stockValuePaisa: stockValueCostPaisa,
        stockValueCostPaisa,
        stockValueSellingPaisa,
        nearestExpiryDate,
        nearestBatchNumber,
      };
    });

    const valuation = {
      totalProducts: items.length,
      totalUnits,
      lowStockCount,
      outOfStockCount,
      expiringSoonCount,
      totalCostValuePaisa,
      totalSellingValuePaisa,
      potentialProfitPaisa: Math.max(
        0,
        totalSellingValuePaisa - totalCostValuePaisa
      ),
    };

    return {
      totalProducts: items.length,
      lowStockCount,
      outOfStockCount,
      totalValuationPaisa: totalCostValuePaisa,
      valuation,
      items,
    };
  },

  async listMovements(shopId: string, query: StockMovementQueryInput) {
    const movementTypesFilter =
      query.movementFilter === 'ADJUSTMENT'
        ? { in: ['ADJUSTMENT_IN' as const, 'ADJUSTMENT_OUT' as const] }
        : query.movementFilter === 'TRANSFER'
          ? { in: ['TRANSFER_IN' as const, 'TRANSFER_OUT' as const] }
          : query.movementFilter === 'RETURN'
            ? { in: ['RETURN_IN' as const, 'RETURN_OUT' as const] }
            : query.movementFilter !== 'all'
              ? query.movementFilter
              : undefined;

    const where = {
      shopId,
      deletedAt: null,
      ...(query.productId ? { productId: query.productId } : {}),
      ...(movementTypesFilter ? { movementType: movementTypesFilter } : {}),
      ...(query.search
        ? {
            OR: [
              { note: { contains: query.search, mode: 'insensitive' as const } },
              {
                batchNumber: {
                  contains: query.search,
                  mode: 'insensitive' as const,
                },
              },
              {
                product: {
                  OR: [
                    {
                      name: {
                        contains: query.search,
                        mode: 'insensitive' as const,
                      },
                    },
                    {
                      sku: {
                        contains: query.search,
                        mode: 'insensitive' as const,
                      },
                    },
                  ],
                },
              },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.stockMovement.count({ where }),
      prisma.stockMovement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          product: { select: { id: true, name: true, baseUnit: true } },
        },
      }),
    ]);

    return {
      items: items.map((m) => ({ ...m, quantityDelta: Number(m.quantityDelta) })),
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  },

  async adjustStock(
    shopId: string,
    actorUserId: string,
    input: StockAdjustmentInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const [product, settings] = await Promise.all([
        tx.product.findFirst({
          where: { id: input.productId, shopId, deletedAt: null },
        }),
        tx.shopSettings.findUnique({ where: { shopId } }),
      ]);

      if (!product) {
        throw AppError.notFound('পণ্য পাওয়া যায়নি');
      }

      const factor =
        input.unitMode === 'pack'
          ? Math.max(1, Number(product.packConversionFactor))
          : 1;
      const baseQty = convertToBaseUnitQuantity(input.quantity, factor);
      if (baseQty <= 0) {
        throw AppError.badRequest('সমন্বয়ের পরিমাণ ০-এর বেশি হতে হবে');
      }

      if (input.direction === 'out') {
        const agg = await tx.stockMovement.aggregate({
          where: { shopId, productId: product.id, deletedAt: null },
          _sum: { quantityDelta: true },
        });
        const currentQty = Number(agg._sum.quantityDelta ?? 0);
        const check = canFulfillStock({
          currentQty,
          requestedBaseQty: baseQty,
          allowNegativeStock: settings?.allowNegativeStock ?? false,
        });
        if (!check.allowed) {
          throw new AppError(
            409,
            'INSUFFICIENT_STOCK',
            'পর্যাপ্ত স্টক নেই — সমন্বয় করা সম্ভব নয়'
          );
        }
      }

      const delta = input.direction === 'in' ? baseQty : -Math.abs(baseQty);
      const unitCostPaisa =
        input.unitCostPaisa && input.unitCostPaisa > 0
          ? input.unitCostPaisa
          : product.purchasePricePaisa;

      const movement = await tx.stockMovement.create({
        data: {
          shopId,
          productId: product.id,
          variantId: input.variantId ?? null,
          movementType:
            input.direction === 'in' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          quantityDelta: delta,
          unitCostPaisa,
          batchNumber: input.batchNumber || null,
          expiryDate: parseOptionalExpiryDate(input.expiryDate),
          referenceType: 'adjustment',
          note: input.note,
          createdBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'STOCK_ADJUSTED',
        entityType: 'stock_movement',
        entityId: movement.id,
        metadata: { productId: product.id, delta },
        ipAddress,
      });

      return { ...movement, quantityDelta: Number(movement.quantityDelta) };
    });
  },

  async transferStock(
    shopId: string,
    actorUserId: string,
    input: StockTransferInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const [product, settings] = await Promise.all([
        tx.product.findFirst({
          where: { id: input.productId, shopId, deletedAt: null },
        }),
        tx.shopSettings.findUnique({ where: { shopId } }),
      ]);

      if (!product) {
        throw AppError.notFound('পণ্য পাওয়া যায়নি');
      }

      const factor =
        input.unitMode === 'pack'
          ? Math.max(1, Number(product.packConversionFactor))
          : 1;
      const baseQty = convertToBaseUnitQuantity(input.quantity, factor);
      if (baseQty <= 0) {
        throw AppError.badRequest('ট্রান্সফারের পরিমাণ ০-এর বেশি হতে হবে');
      }

      const agg = await tx.stockMovement.aggregate({
        where: { shopId, productId: product.id, deletedAt: null },
        _sum: { quantityDelta: true },
      });
      const currentQty = Number(agg._sum.quantityDelta ?? 0);
      const check = canFulfillStock({
        currentQty,
        requestedBaseQty: baseQty,
        allowNegativeStock: settings?.allowNegativeStock ?? false,
      });
      if (!check.allowed) {
        throw new AppError(
          409,
          'INSUFFICIENT_STOCK',
          'ট্রান্সফারের জন্য পর্যাপ্ত স্টক নেই'
        );
      }

      const noteSuffix = input.note ? ` · ${input.note}` : '';
      const movement = await tx.stockMovement.create({
        data: {
          shopId,
          productId: product.id,
          movementType: 'TRANSFER_OUT',
          quantityDelta: -baseQty,
          unitCostPaisa: product.purchasePricePaisa,
          referenceType: 'transfer',
          note: `ট্রান্সফার -> ${input.targetLocationLabel}${noteSuffix}`,
          createdBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'STOCK_TRANSFERRED',
        entityType: 'stock_movement',
        entityId: movement.id,
        metadata: {
          productId: product.id,
          quantity: baseQty,
          targetLocation: input.targetLocationLabel,
        },
        ipAddress,
      });

      return { ...movement, quantityDelta: Number(movement.quantityDelta) };
    });
  },
};
