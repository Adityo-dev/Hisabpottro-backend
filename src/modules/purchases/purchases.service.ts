import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  calculateWeightedAverageCostPaisa,
  convertToBaseUnitQuantity,
} from '../../common/utils/calculations/inventory.calculation';
import { derivePaymentStatus } from '../../common/utils/calculations/payment.calculation';
import {
  calculateInvoiceTotals,
  calculateLineItemNetPaisa,
} from '../../common/utils/calculations/sales.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type { CreatePurchaseInput } from './purchases.schema';

export const purchasesService = {
  async listPurchases(
    shopId: string,
    page: number,
    limit: number,
    search?: string
  ) {
    const where = {
      shopId,
      deletedAt: null,
      ...(search
        ? {
            OR: [
              {
                invoiceNo: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
              {
                supplier: {
                  companyName: {
                    contains: search,
                    mode: 'insensitive' as const,
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.purchase.count({ where }),
      prisma.purchase.findMany({
        where,
        orderBy: { purchasedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          supplier: { select: { id: true, name: true, companyName: true } },
          _count: { select: { items: true } },
        },
      }),
    ]);

    return { items, meta: buildPaginationMeta(page, limit, total) };
  },

  async getPurchaseById(shopId: string, purchaseId: string) {
    const purchase = await prisma.purchase.findFirst({
      where: { id: purchaseId, shopId, deletedAt: null },
      include: {
        supplier: { select: { id: true, name: true, companyName: true } },
        items: { where: { deletedAt: null } },
      },
    });
    if (!purchase) {
      throw AppError.notFound('ক্রয় চালান পাওয়া যায়নি');
    }
    return {
      ...purchase,
      items: purchase.items.map((item) => ({
        ...item,
        baseQuantity: Number(item.baseQuantity),
        displayQuantity: Number(item.displayQuantity),
        conversionFactor: Number(item.conversionFactor),
      })),
    };
  },

  async createPurchase(
    shopId: string,
    actorUserId: string,
    input: CreatePurchaseInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, shopId, deletedAt: null },
      });
      if (!supplier) {
        throw AppError.badRequest('সাপ্লায়ার তথ্য সঠিক নয়');
      }

      const productIds = Array.from(new Set(input.lines.map((l) => l.productId)));
      const products = await tx.product.findMany({
        where: { shopId, id: { in: productIds }, deletedAt: null },
      });
      const productMap = new Map(products.map((p) => [p.id, p]));

      const stockRows = await tx.stockMovement.groupBy({
        by: ['productId'],
        where: { shopId, productId: { in: productIds }, deletedAt: null },
        _sum: { quantityDelta: true },
      });
      const stockMap = new Map<string, number>();
      for (const row of stockRows) {
        stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
      }

      const preparedLines = input.lines.map((line) => {
        const product = productMap.get(line.productId);
        if (!product) {
          throw AppError.badRequest('নির্বাচিত পণ্য পাওয়া যায়নি');
        }
        const factor =
          line.usePack && product.packUnit
            ? Number(product.packConversionFactor)
            : 1;
        const baseQuantity = convertToBaseUnitQuantity(line.quantity, factor);
        const baseCostPerUnit =
          factor > 1
            ? Math.round(line.unitCostPaisa / factor)
            : line.unitCostPaisa;

        const netTotalPaisa = calculateLineItemNetPaisa({
          quantity: line.quantity,
          unitPricePaisa: line.unitCostPaisa,
          lineDiscountPaisa: line.lineDiscountPaisa,
        });

        return {
          product,
          variantId: line.variantId ?? null,
          unitName:
            line.usePack && product.packUnit
              ? product.packUnit
              : product.baseUnit,
          baseQuantity,
          displayQuantity: line.quantity,
          conversionFactor: factor,
          unitCostPaisa: line.unitCostPaisa,
          baseCostPerUnit,
          discountPaisa: line.lineDiscountPaisa,
          netTotalPaisa,
          batchNumber: line.batchNumber ?? null,
          expiryDate: line.expiryDate ? new Date(line.expiryDate) : null,
        };
      });

      const totals = calculateInvoiceTotals({
        lines: preparedLines.map((l) => ({
          quantity: l.displayQuantity,
          unitPricePaisa: l.unitCostPaisa,
          lineDiscountPaisa: l.discountPaisa,
        })),
        orderDiscountMode: 'fixed',
        orderDiscountValue: input.orderDiscountPaisa,
      });

      const cappedPaid = Math.min(input.paidPaisa, totals.grandTotalPaisa);
      const paymentStatus = derivePaymentStatus(totals.grandTotalPaisa, cappedPaid);
      const count = await tx.purchase.count({ where: { shopId } });
      const invoiceNo = `PUR-${String(count + 1).padStart(4, '0')}`;
      const now = new Date();

      const purchase = await tx.purchase.create({
        data: {
          shopId,
          invoiceNo,
          supplierId: supplier.id,
          subtotalPaisa: totals.subtotalPaisa,
          discountPaisa: totals.orderDiscountPaisa,
          taxPaisa: 0,
          grandTotalPaisa: totals.grandTotalPaisa,
          paidPaisa: cappedPaid,
          paymentStatus,
          status: 'completed',
          note: input.note ?? null,
          purchasedBy: actorUserId,
          purchasedAt: now,
        },
      });

      for (const line of preparedLines) {
        const existingQty = stockMap.get(line.product.id) ?? 0;
        const newAvgCost = calculateWeightedAverageCostPaisa({
          existingQty,
          existingAvgCostPaisa: line.product.purchasePricePaisa,
          incomingQty: line.baseQuantity,
          incomingUnitCostPaisa: line.baseCostPerUnit,
        });
        stockMap.set(line.product.id, existingQty + line.baseQuantity);

        await tx.product.update({
          where: { id: line.product.id },
          data: { purchasePricePaisa: newAvgCost },
        });

        await tx.purchaseItem.create({
          data: {
            purchaseId: purchase.id,
            productId: line.product.id,
            variantId: line.variantId,
            productName: line.product.name,
            unitName: line.unitName,
            baseQuantity: line.baseQuantity,
            displayQuantity: line.displayQuantity,
            conversionFactor: line.conversionFactor,
            unitCostPaisa: line.unitCostPaisa,
            discountPaisa: line.discountPaisa,
            netTotalPaisa: line.netTotalPaisa,
            batchNumber: line.batchNumber,
            expiryDate: line.expiryDate,
          },
        });

        await tx.stockMovement.create({
          data: {
            shopId,
            productId: line.product.id,
            variantId: line.variantId,
            movementType: 'PURCHASE',
            quantityDelta: line.baseQuantity,
            unitCostPaisa: line.baseCostPerUnit,
            batchNumber: line.batchNumber,
            expiryDate: line.expiryDate,
            referenceType: 'purchase',
            referenceId: purchase.id,
            note: `ক্রয় চালান ${invoiceNo}`,
            createdBy: actorUserId,
            createdAt: now,
          },
        });
      }

      await tx.ledgerEntry.create({
        data: {
          shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          entryType: 'PURCHASE_BILL',
          debitPaisa: 0,
          creditPaisa: totals.grandTotalPaisa,
          referenceType: 'purchase',
          referenceId: purchase.id,
          note: `ক্রয় বিল ${invoiceNo}`,
          entryDate: now,
        },
      });

      if (cappedPaid > 0) {
        const payment = await tx.payment.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: supplier.id,
            referenceType: 'purchase',
            referenceId: purchase.id,
            direction: 'out',
            method: input.method,
            amountPaisa: cappedPaid,
            note: `ক্রয় বাবদ পরিশোধ (${invoiceNo})`,
            paidAt: now,
            recordedBy: actorUserId,
          },
        });

        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: supplier.id,
            entryType: 'PURCHASE_PAYMENT',
            debitPaisa: cappedPaid,
            creditPaisa: 0,
            referenceType: 'payment',
            referenceId: payment.id,
            note: `ক্রয়ের বিপরীতে পরিশোধ (${invoiceNo})`,
            entryDate: now,
          },
        });

        await tx.cashbookEntry.create({
          data: {
            shopId,
            entryType: 'CASH_OUT',
            paymentMethod: input.method,
            amountPaisa: cappedPaid,
            categoryLabel: 'পণ্য ক্রয়',
            referenceType: 'purchase',
            referenceId: purchase.id,
            note: supplier.companyName,
            entryAt: now,
            recordedBy: actorUserId,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PURCHASE_CREATED',
        entityType: 'purchase',
        entityId: purchase.id,
        metadata: { invoiceNo, grandTotalPaisa: totals.grandTotalPaisa },
        ipAddress,
      });

      return purchase;
    });
  },
};
