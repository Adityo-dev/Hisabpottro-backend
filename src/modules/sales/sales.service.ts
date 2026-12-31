import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  canFulfillStock,
  convertToBaseUnitQuantity,
} from '../../common/utils/calculations/inventory.calculation';
import { derivePaymentStatus } from '../../common/utils/calculations/payment.calculation';
import {
  calculateInvoiceTotals,
  calculateLineItemNetPaisa,
  calculateReturnLineRefundPaisa,
} from '../../common/utils/calculations/sales.calculation';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CreateSaleInput,
  SaleReturnInput,
  SalesQueryInput,
} from './sales.schema';

export const salesService = {
  async listSales(shopId: string, query: SalesQueryInput) {
    const where = {
      shopId,
      deletedAt: null,
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              {
                invoiceNo: {
                  contains: query.search,
                  mode: 'insensitive' as const,
                },
              },
              {
                customer: {
                  name: { contains: query.search, mode: 'insensitive' as const },
                },
              },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.sale.count({ where }),
      prisma.sale.findMany({
        where,
        orderBy: { soldAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          _count: { select: { items: true } },
        },
      }),
    ]);

    return { items, meta: buildPaginationMeta(query.page, query.limit, total) };
  },

  async getSaleById(shopId: string, saleId: string) {
    const sale = await prisma.sale.findFirst({
      where: { id: saleId, shopId, deletedAt: null },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        items: { where: { deletedAt: null } },
      },
    });
    if (!sale) {
      throw AppError.notFound('বিক্রয় চালান পাওয়া যায়নি');
    }

    const payments = await prisma.payment.findMany({
      where: { shopId, referenceType: 'sale', referenceId: saleId, deletedAt: null },
      orderBy: { paidAt: 'asc' },
    });

    return {
      ...sale,
      items: sale.items.map((item) => ({
        ...item,
        baseQuantity: Number(item.baseQuantity),
        displayQuantity: Number(item.displayQuantity),
        conversionFactor: Number(item.conversionFactor),
      })),
      payments,
    };
  },

  async createSale(
    shopId: string,
    actorUserId: string,
    input: CreateSaleInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const settings = await tx.shopSettings.findUnique({ where: { shopId } });
      const allowNegativeStock = settings?.allowNegativeStock ?? false;
      const roundToTaka = settings?.roundToTaka ?? false;
      const effectiveTaxPercent =
        input.taxRatePercent ?? Number(settings?.defaultTaxPercent ?? 0);

      let customerName: string | null = null;
      if (input.customerId) {
        const customer = await tx.customer.findFirst({
          where: { id: input.customerId, shopId, deletedAt: null },
        });
        if (!customer) {
          throw AppError.badRequest('কাস্টমার তথ্য সঠিক নয়');
        }
        customerName = customer.name;
      }

      const productIds = Array.from(new Set(input.lines.map((l) => l.productId)));
      const products = await tx.product.findMany({
        where: {
          shopId,
          id: { in: productIds },
          deletedAt: null,
          status: 'active',
        },
        include: { variants: { where: { deletedAt: null } } },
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

      interface PreparedSaleLine {
        readonly productId: string;
        readonly variantId: string | null;
        readonly productName: string;
        readonly unitName: string;
        readonly baseQuantity: number;
        readonly displayQuantity: number;
        readonly conversionFactor: number;
        readonly unitPricePaisa: number;
        readonly costPricePaisa: number;
        readonly discountPaisa: number;
        readonly netTotalPaisa: number;
      }

      const preparedLines: PreparedSaleLine[] = [];

      for (const line of input.lines) {
        const product = productMap.get(line.productId);
        if (!product) {
          throw AppError.badRequest('নির্বাচিত পণ্য পাওয়া যায়নি বা আর্কাইভ করা হয়েছে');
        }

        const variant = line.variantId
          ? product.variants.find((v) => v.id === line.variantId)
          : undefined;
        if (line.variantId && !variant) {
          throw AppError.badRequest('পণ্যের ভ্যারিয়েন্ট সঠিক নয়');
        }

        const packFactor =
          line.usePack && product.packUnit
            ? Number(product.packConversionFactor)
            : 1;
        const baseQuantity = convertToBaseUnitQuantity(line.quantity, packFactor);
        const available = stockMap.get(product.id) ?? 0;

        const stockCheck = canFulfillStock({
          currentQty: available,
          requestedBaseQty: baseQuantity,
          allowNegativeStock,
        });
        if (!stockCheck.allowed) {
          throw new AppError(
            409,
            'INSUFFICIENT_STOCK',
            `${product.name}-এর পর্যাপ্ত স্টক নেই`
          );
        }
        stockMap.set(product.id, stockCheck.remainingQty);

        const baseSell = line.useWholesalePrice
          ? (variant?.wholesalePricePaisa ?? product.wholesalePricePaisa)
          : (variant?.sellingPricePaisa ?? product.sellingPricePaisa);
        const baseCost = variant?.purchasePricePaisa ?? product.purchasePricePaisa;

        const unitPricePaisa =
          packFactor > 1 ? Math.round(baseSell * packFactor) : baseSell;
        const netTotalPaisa = calculateLineItemNetPaisa({
          quantity: line.quantity,
          unitPricePaisa,
          lineDiscountPaisa: line.lineDiscountPaisa,
        });

        preparedLines.push({
          productId: product.id,
          variantId: variant?.id ?? null,
          productName: variant ? `${product.name} (${variant.name})` : product.name,
          unitName:
            line.usePack && product.packUnit
              ? product.packUnit
              : product.baseUnit,
          baseQuantity,
          displayQuantity: line.quantity,
          conversionFactor: packFactor,
          unitPricePaisa,
          costPricePaisa: baseCost,
          discountPaisa: line.lineDiscountPaisa,
          netTotalPaisa,
        });
      }

      const totals = calculateInvoiceTotals({
        lines: preparedLines.map((l) => ({
          quantity: l.displayQuantity,
          unitPricePaisa: l.unitPricePaisa,
          lineDiscountPaisa: l.discountPaisa,
        })),
        orderDiscountMode: input.orderDiscountMode,
        orderDiscountValue: input.orderDiscountValue,
        taxRatePercent: effectiveTaxPercent,
        roundToTaka,
      });

      const cappedPaid = Math.min(input.paidPaisa, totals.grandTotalPaisa);
      if (cappedPaid < totals.grandTotalPaisa && !input.customerId) {
        throw AppError.badRequest('বাকি রাখতে চাইলে কাস্টমার নির্বাচন করা আবশ্যক');
      }

      const paymentStatus = derivePaymentStatus(totals.grandTotalPaisa, cappedPaid);
      const count = await tx.sale.count({ where: { shopId } });
      const invoiceNo = `INV-${String(count + 1).padStart(4, '0')}`;
      const now = new Date();

      const sale = await tx.sale.create({
        data: {
          shopId,
          invoiceNo,
          customerId: input.customerId ?? null,
          subtotalPaisa: totals.subtotalPaisa,
          discountPaisa: totals.orderDiscountPaisa,
          taxPaisa: totals.taxPaisa,
          roundOffPaisa: totals.roundOffPaisa,
          grandTotalPaisa: totals.grandTotalPaisa,
          paidPaisa: cappedPaid,
          paymentStatus,
          status: 'completed',
          note: input.note ?? null,
          soldBy: actorUserId,
          soldAt: now,
        },
      });

      for (const item of preparedLines) {
        await tx.saleItem.create({
          data: {
            saleId: sale.id,
            ...item,
          },
        });
        await tx.stockMovement.create({
          data: {
            shopId,
            productId: item.productId,
            variantId: item.variantId,
            movementType: 'SALE',
            quantityDelta: -item.baseQuantity,
            unitCostPaisa: item.costPricePaisa,
            referenceType: 'sale',
            referenceId: sale.id,
            note: `বিক্রয় চালান ${invoiceNo}`,
            createdBy: actorUserId,
            createdAt: now,
          },
        });
      }

      if (input.customerId) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: input.customerId,
            entryType: 'SALE_CHARGE',
            debitPaisa: totals.grandTotalPaisa,
            creditPaisa: 0,
            referenceType: 'sale',
            referenceId: sale.id,
            note: `বিক্রি ${invoiceNo}`,
            entryDate: now,
          },
        });
      }

      if (cappedPaid > 0) {
        const payment = await tx.payment.create({
          data: {
            shopId,
            partyType: input.customerId ? 'customer' : null,
            partyId: input.customerId ?? null,
            referenceType: 'sale',
            referenceId: sale.id,
            direction: 'in',
            method: input.method,
            amountPaisa: cappedPaid,
            note: `বিক্রি ${invoiceNo} আদায়`,
            paidAt: now,
            recordedBy: actorUserId,
          },
        });

        if (input.customerId) {
          await tx.ledgerEntry.create({
            data: {
              shopId,
              partyType: 'customer',
              partyId: input.customerId,
              entryType: 'SALE_PAYMENT',
              debitPaisa: 0,
              creditPaisa: cappedPaid,
              referenceType: 'payment',
              referenceId: payment.id,
              note: `পেমেন্ট আদায় (${invoiceNo})`,
              entryDate: now,
            },
          });
        }

        await tx.cashbookEntry.create({
          data: {
            shopId,
            entryType: 'CASH_IN',
            paymentMethod: input.method,
            amountPaisa: cappedPaid,
            categoryLabel: 'পণ্য বিক্রি',
            referenceType: 'sale',
            referenceId: sale.id,
            note: customerName ?? 'নগদ বিক্রি',
            entryAt: now,
            recordedBy: actorUserId,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SALE_CREATED',
        entityType: 'sale',
        entityId: sale.id,
        metadata: { invoiceNo, grandTotalPaisa: totals.grandTotalPaisa },
        ipAddress,
      });

      return sale;
    });
  },

  async returnSale(
    shopId: string,
    actorUserId: string,
    saleId: string,
    input: SaleReturnInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id: saleId, shopId, deletedAt: null },
        include: { items: { where: { deletedAt: null } } },
      });
      if (!sale) {
        throw AppError.notFound('বিক্রয় চালান পাওয়া যায়নি');
      }
      if (sale.status === 'void' || sale.status === 'returned') {
        throw AppError.conflict('এই চালান ইতোমধ্যেই সম্পূর্ণ রিটার্ন বা বাতিল করা হয়েছে');
      }

      let totalCreditPaisa = 0;
      let returnedLinesCount = 0;
      const now = new Date();

      for (const reqLine of input.lines) {
        const saleItem = sale.items.find((i) => i.id === reqLine.saleItemId);
        if (!saleItem) {
          throw AppError.badRequest('রিটার্ন আইটেমটি এই চালানে নেই');
        }
        const origQty = Number(saleItem.displayQuantity);
        if (reqLine.returnQuantity > origQty) {
          throw AppError.badRequest('বিক্রয় পরিমাণের চেয়ে বেশি ফেরত দেওয়া যাবে না');
        }
        if (reqLine.returnQuantity === origQty) {
          returnedLinesCount += 1;
        }

        const baseReturnQty = convertToBaseUnitQuantity(
          reqLine.returnQuantity,
          Number(saleItem.conversionFactor)
        );
        const refundPortion = calculateReturnLineRefundPaisa({
          originalLineNetPaisa: saleItem.netTotalPaisa,
          originalSubtotalPaisa: sale.subtotalPaisa,
          originalGrandTotalPaisa: sale.grandTotalPaisa,
          originalQty: origQty,
          returnQty: reqLine.returnQuantity,
        });
        totalCreditPaisa += refundPortion;

        await tx.stockMovement.create({
          data: {
            shopId,
            productId: saleItem.productId,
            variantId: saleItem.variantId,
            movementType: 'RETURN_IN',
            quantityDelta: baseReturnQty,
            unitCostPaisa: saleItem.costPricePaisa,
            referenceType: 'sale_return',
            referenceId: sale.id,
            note: input.note ?? `বিক্রি ফেরত (${sale.invoiceNo})`,
            createdBy: actorUserId,
            createdAt: now,
          },
        });
      }

      const isFullReturn =
        returnedLinesCount === sale.items.length &&
        input.lines.length === sale.items.length;

      const updatedSale = await tx.sale.update({
        where: { id: sale.id },
        data: { status: isFullReturn ? 'returned' : 'partial_return' },
      });

      if (sale.customerId && totalCreditPaisa > 0) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: sale.customerId,
            entryType: 'SALE_RETURN_CREDIT',
            debitPaisa: 0,
            creditPaisa: totalCreditPaisa,
            referenceType: 'sale_return',
            referenceId: sale.id,
            note: input.note ?? `বিক্রি রিটার্ন ক্রেডিট (${sale.invoiceNo})`,
            entryDate: now,
          },
        });
      }

      const cappedCashRefund = Math.min(input.refundPaisa, totalCreditPaisa);
      if (cappedCashRefund > 0) {
        const payment = await tx.payment.create({
          data: {
            shopId,
            partyType: sale.customerId ? 'customer' : null,
            partyId: sale.customerId,
            referenceType: 'sale_return',
            referenceId: sale.id,
            direction: 'out',
            method: input.method,
            amountPaisa: cappedCashRefund,
            note: `রিটার্ন ক্যাশ ফেরত (${sale.invoiceNo})`,
            paidAt: now,
            recordedBy: actorUserId,
          },
        });
        await tx.cashbookEntry.create({
          data: {
            shopId,
            entryType: 'CASH_OUT',
            paymentMethod: input.method,
            amountPaisa: cappedCashRefund,
            categoryLabel: 'বিক্রি ফেরত',
            referenceType: 'payment',
            referenceId: payment.id,
            note: sale.invoiceNo,
            entryAt: now,
            recordedBy: actorUserId,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SALE_RETURNED',
        entityType: 'sale',
        entityId: sale.id,
        metadata: { totalCreditPaisa, cappedCashRefund },
        ipAddress,
      });

      return updatedSale;
    });
  },
};
