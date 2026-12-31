import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  calculateStockValuePaisa,
  canFulfillStock,
} from '../../common/utils/calculations/inventory.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  StockAdjustmentInput,
  StockMovementQueryInput,
} from './inventory.schema';

export const inventoryService = {
  async getSummary(shopId: string) {
    const [products, grouped] = await Promise.all([
      prisma.product.findMany({
        where: { shopId, deletedAt: null, status: 'active' },
        select: {
          id: true,
          name: true,
          sku: true,
          baseUnit: true,
          minStock: true,
          purchasePricePaisa: true,
        },
        orderBy: { name: 'asc' },
      }),
      prisma.stockMovement.groupBy({
        by: ['productId'],
        where: { shopId, deletedAt: null },
        _sum: { quantityDelta: true },
      }),
    ]);

    const stockMap = new Map<string, number>();
    for (const row of grouped) {
      stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
    }

    let totalValuationPaisa = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;

    const items = products.map((p) => {
      const currentStock = stockMap.get(p.id) ?? 0;
      const minStock = Number(p.minStock);
      if (currentStock <= 0) outOfStockCount += 1;
      if (currentStock <= minStock) lowStockCount += 1;
      const stockValuePaisa = calculateStockValuePaisa(
        currentStock,
        p.purchasePricePaisa
      );
      totalValuationPaisa += stockValuePaisa;
      return {
        ...p,
        minStock,
        currentStock,
        stockValuePaisa,
      };
    });

    return {
      totalProducts: items.length,
      lowStockCount,
      outOfStockCount,
      totalValuationPaisa,
      items,
    };
  },

  async listMovements(shopId: string, query: StockMovementQueryInput) {
    const where = {
      shopId,
      deletedAt: null,
      ...(query.productId ? { productId: query.productId } : {}),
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

      if (input.direction === 'out') {
        const agg = await tx.stockMovement.aggregate({
          where: { shopId, productId: product.id, deletedAt: null },
          _sum: { quantityDelta: true },
        });
        const currentQty = Number(agg._sum.quantityDelta ?? 0);
        const check = canFulfillStock({
          currentQty,
          requestedBaseQty: input.quantity,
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

      const delta =
        input.direction === 'in' ? input.quantity : -Math.abs(input.quantity);

      const movement = await tx.stockMovement.create({
        data: {
          shopId,
          productId: product.id,
          variantId: input.variantId ?? null,
          movementType:
            input.direction === 'in' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          quantityDelta: delta,
          unitCostPaisa: product.purchasePricePaisa,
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
};
