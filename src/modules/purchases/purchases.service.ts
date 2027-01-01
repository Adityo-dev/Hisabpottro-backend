import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  calculateWeightedAverageCostPaisa,
  canFulfillStock,
  convertToBaseUnitQuantity,
} from '../../common/utils/calculations/inventory.calculation';
import { derivePaymentStatus } from '../../common/utils/calculations/payment.calculation';
import {
  calculateInvoiceTotals,
  calculateLineItemNetPaisa,
  calculateReturnLineRefundPaisa,
} from '../../common/utils/calculations/sales.calculation';
import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import {
  allocateInvoicePayments,
  buildInvoiceFilterWhere,
  computeInvoiceNetSummary,
  loadInvoiceReturnContext,
  parseOptionalExpiryDate,
} from '../../common/utils/invoice.utils';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CreatePurchaseInput,
  PayPurchaseDueInput,
  PurchaseReturnInput,
  PurchasesQueryInput,
} from './purchases.schema';

export const purchasesService = {
  async listPurchases(shopId: string, query: PurchasesQueryInput) {
    const search = query.search?.trim();
    const normalizedSearch = search ? normalizeDigitsToEnglish(search) : undefined;

    const where = {
      shopId,
      deletedAt: null,
      ...buildInvoiceFilterWhere({
        filter: query.filter,
        paymentStatus: query.paymentStatus,
        status: query.status,
      }),
      ...(search
        ? {
            OR: [
              {
                invoiceNo: {
                  contains: normalizedSearch ?? search,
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
              {
                supplier: {
                  name: { contains: search, mode: 'insensitive' as const },
                },
              },
              {
                supplier: {
                  phone: { contains: normalizedSearch ?? search },
                },
              },
            ],
          }
        : {}),
    };

    const [total, rawItems] = await Promise.all([
      prisma.purchase.count({ where }),
      prisma.purchase.findMany({
        where,
        orderBy: { purchasedAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          supplier: {
            select: { id: true, name: true, companyName: true, phone: true },
          },
          _count: { select: { items: true } },
        },
      }),
    ]);

    const partialReturnIds = rawItems
      .filter((p) => p.status === 'partial_return')
      .map((p) => p.id);

    const [partialPurchaseItems, returnCtx] = await Promise.all([
      partialReturnIds.length > 0
        ? prisma.purchaseItem.findMany({
            where: { purchaseId: { in: partialReturnIds }, deletedAt: null },
          })
        : Promise.resolve([]),
      loadInvoiceReturnContext(
        prisma,
        shopId,
        'purchase_return',
        partialReturnIds
      ),
    ]);

    const itemsByPurchaseId = new Map<string, typeof partialPurchaseItems>();
    for (const item of partialPurchaseItems) {
      const list = itemsByPurchaseId.get(item.purchaseId) ?? [];
      list.push(item);
      itemsByPurchaseId.set(item.purchaseId, list);
    }

    const items = rawItems.map((p) => {
      let payablePaisa =
        p.status === 'void' || p.status === 'returned'
          ? 0
          : Math.max(0, p.grandTotalPaisa - p.paidPaisa);

      if (p.status === 'partial_return') {
        const net = computeInvoiceNetSummary({
          items: itemsByPurchaseId.get(p.id) ?? [],
          subtotalPaisa: p.subtotalPaisa,
          grandTotalPaisa: p.grandTotalPaisa,
          paidPaisa: p.paidPaisa,
          status: p.status,
          returnMovements: returnCtx.movementsByRefId.get(p.id) ?? [],
          cashRefundedPaisa: returnCtx.cashRefundByRefId.get(p.id) ?? 0,
        });
        payablePaisa = net.remainingDuePaisa;
      }

      return {
        ...p,
        payablePaisa,
        itemCount: p._count.items,
      };
    });

    return { items, meta: buildPaginationMeta(query.page, query.limit, total) };
  },

  async getPurchaseById(shopId: string, purchaseId: string) {
    const purchase = await prisma.purchase.findFirst({
      where: { id: purchaseId, shopId, deletedAt: null },
      include: {
        supplier: {
          select: { id: true, name: true, companyName: true, phone: true },
        },
        items: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!purchase) {
      throw AppError.notFound('ক্রয় চালান পাওয়া যায়নি');
    }

    const productIds = Array.from(new Set(purchase.items.map((i) => i.productId)));

    const [payments, returnMovements, stockRows] = await Promise.all([
      prisma.payment.findMany({
        where: {
          shopId,
          referenceType: { in: ['purchase', 'purchase_return'] },
          referenceId: purchaseId,
          deletedAt: null,
        },
        orderBy: { paidAt: 'desc' },
      }),
      prisma.stockMovement.findMany({
        where: {
          shopId,
          referenceType: 'purchase_return',
          referenceId: purchaseId,
          deletedAt: null,
        },
        select: { productId: true, variantId: true, quantityDelta: true },
      }),
      productIds.length > 0
        ? prisma.stockMovement.groupBy({
            by: ['productId'],
            where: { shopId, productId: { in: productIds }, deletedAt: null },
            _sum: { quantityDelta: true },
          })
        : Promise.resolve([]),
    ]);

    const stockMap = new Map<string, number>();
    for (const row of stockRows) {
      stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
    }

    const cashRefundReceivedPaisa = payments
      .filter(
        (p) => p.referenceType === 'purchase_return' && p.direction === 'in'
      )
      .reduce((sum, p) => sum + p.amountPaisa, 0);

    const netSummary = computeInvoiceNetSummary({
      items: purchase.items,
      subtotalPaisa: purchase.subtotalPaisa,
      grandTotalPaisa: purchase.grandTotalPaisa,
      paidPaisa: purchase.paidPaisa,
      status: purchase.status,
      returnMovements,
      cashRefundedPaisa: cashRefundReceivedPaisa,
    });

    return {
      ...purchase,
      payablePaisa: netSummary.remainingDuePaisa,
      returnedValuePaisa: netSummary.returnedValuePaisa,
      cashRefundReceivedPaisa: netSummary.cashRefundedPaisa,
      itemCount: purchase.items.length,
      items: purchase.items.map((item) => ({
        ...item,
        baseQuantity: Number(item.baseQuantity),
        displayQuantity: Number(item.displayQuantity),
        conversionFactor: Number(item.conversionFactor),
        returnedDisplayQuantity:
          netSummary.itemSummaries.get(item.id)?.returnedDisplayQuantity ?? 0,
        currentProductStock: stockMap.get(item.productId) ?? 0,
      })),
      payments,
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
          batchNumber: line.batchNumber?.trim() || null,
          expiryDate: parseOptionalExpiryDate(line.expiryDate),
        };
      });

      const discountMode = input.orderDiscountMode ?? 'fixed';
      const discountValue =
        input.orderDiscountValue ?? input.orderDiscountPaisa ?? 0;

      const totals = calculateInvoiceTotals({
        lines: preparedLines.map((l) => ({
          quantity: l.displayQuantity,
          unitPricePaisa: l.unitCostPaisa,
          lineDiscountPaisa: l.discountPaisa,
        })),
        orderDiscountMode: discountMode,
        orderDiscountValue: discountValue,
        taxRatePercent: input.taxRatePercent,
      });

      const { totalPaidPaisa: cappedPaid, allocatedPayments } =
        allocateInvoicePayments({
          payments: input.payments,
          fallbackPaidPaisa: input.paidPaisa,
          fallbackMethod: input.method,
          grandTotalPaisa: totals.grandTotalPaisa,
        });

      const paymentStatus = derivePaymentStatus(
        totals.grandTotalPaisa,
        cappedPaid
      );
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
          taxPaisa: totals.taxPaisa,
          grandTotalPaisa: totals.grandTotalPaisa,
          paidPaisa: cappedPaid,
          paymentStatus,
          status: 'completed',
          note: input.note?.trim() || null,
          purchasedBy: actorUserId,
          purchasedAt: now,
        },
      });

      const costMap = new Map<string, number>(
        products.map((p) => [p.id, p.purchasePricePaisa])
      );

      for (const line of preparedLines) {
        const existingQty = stockMap.get(line.product.id) ?? 0;
        const existingAvgCostPaisa =
          costMap.get(line.product.id) ?? line.product.purchasePricePaisa;
        const newAvgCost = calculateWeightedAverageCostPaisa({
          existingQty,
          existingAvgCostPaisa,
          incomingQty: line.baseQuantity,
          incomingUnitCostPaisa: line.baseCostPerUnit,
        });
        stockMap.set(line.product.id, existingQty + line.baseQuantity);
        costMap.set(line.product.id, newAvgCost);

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

      for (const alloc of allocatedPayments) {
        const payment = await tx.payment.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: supplier.id,
            referenceType: 'purchase',
            referenceId: purchase.id,
            direction: 'out',
            method: alloc.method,
            amountPaisa: alloc.amountPaisa,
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
            debitPaisa: alloc.amountPaisa,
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
            paymentMethod: alloc.method,
            amountPaisa: alloc.amountPaisa,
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

  async payPurchaseDue(
    shopId: string,
    actorUserId: string,
    purchaseId: string,
    input: PayPurchaseDueInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findFirst({
        where: { id: purchaseId, shopId, deletedAt: null },
        include: {
          supplier: { select: { id: true, name: true, companyName: true } },
          items: { where: { deletedAt: null } },
        },
      });
      if (!purchase) {
        throw AppError.notFound('ক্রয় চালান পাওয়া যায়নি');
      }
      if (purchase.status === 'void' || purchase.status === 'returned') {
        throw AppError.conflict('রিটার্ন বা বাতিল চালানে দেনা পরিশোধ করা যাবে না');
      }

      const returnCtx = await loadInvoiceReturnContext(
        tx,
        shopId,
        'purchase_return',
        purchase.status === 'partial_return' ? [purchase.id] : []
      );
      const netSummary = computeInvoiceNetSummary({
        items: purchase.items,
        subtotalPaisa: purchase.subtotalPaisa,
        grandTotalPaisa: purchase.grandTotalPaisa,
        paidPaisa: purchase.paidPaisa,
        status: purchase.status,
        returnMovements: returnCtx.movementsByRefId.get(purchase.id) ?? [],
        cashRefundedPaisa: returnCtx.cashRefundByRefId.get(purchase.id) ?? 0,
      });

      const supplierLedgerAgg = await tx.ledgerEntry.aggregate({
        where: {
          shopId,
          partyType: 'supplier',
          partyId: purchase.supplierId,
          deletedAt: null,
        },
        _sum: { debitPaisa: true, creditPaisa: true },
      });
      const supplierNetPayable = Math.max(
        0,
        (supplierLedgerAgg._sum.creditPaisa ?? 0) -
          (supplierLedgerAgg._sum.debitPaisa ?? 0)
      );

      const maxPayable = Math.min(netSummary.remainingDuePaisa, supplierNetPayable);
      if (maxPayable <= 0) {
        throw AppError.badRequest('এই চালানে কোনো বকেয়া দেনা নেই');
      }
      if (input.amountPaisa > maxPayable) {
        throw AppError.badRequest(
          `বকেয়ার (৳ ${(maxPayable / 100).toFixed(2)}) চেয়ে বেশি টাকা পরিশোধ করা যাবে না`
        );
      }

      const nextPaid = purchase.paidPaisa + input.amountPaisa;
      const nextPaymentStatus = derivePaymentStatus(
        netSummary.netGrandTotalPaisa,
        netSummary.rawNetPaidPaisa + input.amountPaisa
      );
      const now = new Date();
      const noteText =
        input.note?.trim() || `${purchase.invoiceNo} দেনা পরিশোধ`;

      const updatedPurchase = await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          paidPaisa: nextPaid,
          paymentStatus: nextPaymentStatus,
        },
      });

      const payment = await tx.payment.create({
        data: {
          shopId,
          partyType: 'supplier',
          partyId: purchase.supplierId,
          referenceType: 'purchase',
          referenceId: purchase.id,
          direction: 'out',
          method: input.method,
          amountPaisa: input.amountPaisa,
          note: noteText,
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

      await tx.ledgerEntry.create({
        data: {
          shopId,
          partyType: 'supplier',
          partyId: purchase.supplierId,
          entryType: 'SUPPLIER_PAYMENT',
          debitPaisa: input.amountPaisa,
          creditPaisa: 0,
          referenceType: 'payment',
          referenceId: payment.id,
          note: noteText,
          entryDate: now,
        },
      });

      await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: 'CASH_OUT',
          paymentMethod: input.method,
          amountPaisa: input.amountPaisa,
          categoryLabel: 'সাপ্লায়ার পরিশোধ',
          referenceType: 'purchase',
          referenceId: purchase.id,
          note: `${purchase.invoiceNo} · ${purchase.supplier.companyName}`,
          entryAt: now,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PURCHASE_DUE_PAID',
        entityType: 'payment',
        entityId: payment.id,
        metadata: {
          purchaseId: purchase.id,
          invoiceNo: purchase.invoiceNo,
          amountPaisa: input.amountPaisa,
        },
        ipAddress,
      });

      return { purchase: updatedPurchase, payment };
    });
  },

  async returnPurchase(
    shopId: string,
    actorUserId: string,
    purchaseId: string,
    input: PurchaseReturnInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findFirst({
        where: { id: purchaseId, shopId, deletedAt: null },
        include: {
          supplier: { select: { id: true, name: true, companyName: true } },
          items: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
        },
      });
      if (!purchase) {
        throw AppError.notFound('ক্রয় চালান পাওয়া যায়নি');
      }
      if (purchase.status === 'void' || purchase.status === 'returned') {
        throw AppError.conflict('এই চালান ইতোমধ্যেই সম্পূর্ণ রিটার্ন বা বাতিল করা হয়েছে');
      }

      const productIds = Array.from(
        new Set(purchase.items.map((item) => item.productId))
      );

      const [settings, priorCtx, stockRows] = await Promise.all([
        tx.shopSettings.findUnique({ where: { shopId } }),
        loadInvoiceReturnContext(tx, shopId, 'purchase_return', [purchase.id]),
        productIds.length > 0
          ? tx.stockMovement.groupBy({
              by: ['productId'],
              where: { shopId, productId: { in: productIds }, deletedAt: null },
              _sum: { quantityDelta: true },
            })
          : Promise.resolve([]),
      ]);

      const allowNegative = settings?.allowNegativeStock ?? false;
      const priorMovements = priorCtx.movementsByRefId.get(purchase.id) ?? [];
      const priorCashReceived = priorCtx.cashRefundByRefId.get(purchase.id) ?? 0;
      const preReturnSummary = computeInvoiceNetSummary({
        items: purchase.items,
        subtotalPaisa: purchase.subtotalPaisa,
        grandTotalPaisa: purchase.grandTotalPaisa,
        paidPaisa: purchase.paidPaisa,
        status: purchase.status,
        returnMovements: priorMovements,
        cashRefundedPaisa: priorCashReceived,
      });
      const stockMap = new Map<string, number>();
      for (const row of stockRows) {
        stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
      }

      let totalCreditPaisa = 0;
      const now = new Date();
      const noteText =
        input.note?.trim() || `ক্রয় রিটার্ন (${purchase.invoiceNo})`;
      const newReturnByItem = new Map<string, number>();

      for (const reqLine of input.lines) {
        const purchaseItem = purchase.items.find(
          (i) => i.id === reqLine.purchaseItemId
        );
        if (!purchaseItem) {
          throw AppError.badRequest('রিটার্ন আইটেমটি এই ক্রয় চালানে নেই');
        }
        const origQty = Number(purchaseItem.displayQuantity);
        const alreadyReturned =
          preReturnSummary.itemSummaries.get(purchaseItem.id)
            ?.returnedDisplayQuantity ?? 0;
        const pendingAdd = newReturnByItem.get(purchaseItem.id) ?? 0;
        const remainingReturnable = Math.max(
          0,
          origQty - alreadyReturned - pendingAdd
        );
        if (reqLine.returnQuantity > remainingReturnable) {
          throw AppError.badRequest(
            `${purchaseItem.productName}-এর সর্বোচ্চ ${remainingReturnable} ${purchaseItem.unitName} ফেরত দেওয়া যাবে`
          );
        }

        const factor = Math.max(1, Number(purchaseItem.conversionFactor));
        const baseQty = convertToBaseUnitQuantity(reqLine.returnQuantity, factor);
        const available = stockMap.get(purchaseItem.productId) ?? 0;
        const stockCheck = canFulfillStock({
          currentQty: available,
          requestedBaseQty: baseQty,
          allowNegativeStock: allowNegative,
        });
        if (!stockCheck.allowed) {
          throw new AppError(
            409,
            'INSUFFICIENT_STOCK',
            `${purchaseItem.productName}-এর স্টকে পর্যাপ্ত পরিমাণ নেই`
          );
        }
        stockMap.set(purchaseItem.productId, stockCheck.remainingQty);
        newReturnByItem.set(
          purchaseItem.id,
          pendingAdd + reqLine.returnQuantity
        );

        const lineCredit = calculateReturnLineRefundPaisa({
          originalLineNetPaisa: purchaseItem.netTotalPaisa,
          originalSubtotalPaisa: purchase.subtotalPaisa,
          originalGrandTotalPaisa: purchase.grandTotalPaisa,
          originalQty: origQty,
          returnQty: reqLine.returnQuantity,
        });
        totalCreditPaisa += lineCredit;

        await tx.stockMovement.create({
          data: {
            shopId,
            productId: purchaseItem.productId,
            variantId: purchaseItem.variantId,
            movementType: 'RETURN_OUT',
            quantityDelta: -baseQty,
            unitCostPaisa: Math.round(purchaseItem.unitCostPaisa / factor),
            referenceType: 'purchase_return',
            referenceId: purchase.id,
            note: noteText,
            createdBy: actorUserId,
            createdAt: now,
          },
        });
      }

      const maxCashRefundReceived = Math.min(
        totalCreditPaisa,
        Math.max(0, totalCreditPaisa - preReturnSummary.remainingDuePaisa)
      );
      if (input.refundReceivedPaisa > maxCashRefundReceived) {
        throw AppError.badRequest(
          preReturnSummary.remainingDuePaisa > 0
            ? `দেনা সমন্বয়ের পর সর্বোচ্চ ৳ ${(maxCashRefundReceived / 100).toFixed(2)} নগদ ফেরত নেওয়া যাবে`
            : `রিটার্ন মূল্যের (৳ ${(totalCreditPaisa / 100).toFixed(2)}) বেশি নগদ ফেরত নেওয়া যাবে না`
        );
      }

      const isFullReturn = purchase.items.every((item) => {
        const origQty = Number(item.displayQuantity);
        const returned =
          (preReturnSummary.itemSummaries.get(item.id)
            ?.returnedDisplayQuantity ?? 0) +
          (newReturnByItem.get(item.id) ?? 0);
        return returned >= origQty - 1e-6;
      });

      const cappedCashReceived = input.refundReceivedPaisa;
      const netGrandAfterReturn = isFullReturn
        ? 0
        : Math.max(0, preReturnSummary.netGrandTotalPaisa - totalCreditPaisa);
      const netPaidAfterReturn = Math.max(
        0,
        preReturnSummary.rawNetPaidPaisa - cappedCashReceived
      );
      const nextPaymentStatus = derivePaymentStatus(
        netGrandAfterReturn,
        netPaidAfterReturn
      );

      const updatedPurchase = await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          status: isFullReturn ? 'returned' : 'partial_return',
          paymentStatus: nextPaymentStatus,
        },
      });

      if (totalCreditPaisa > 0) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: purchase.supplierId,
            entryType: 'PURCHASE_RETURN_DEBIT',
            debitPaisa: totalCreditPaisa,
            creditPaisa: cappedCashReceived,
            referenceType: 'purchase_return',
            referenceId: purchase.id,
            note: noteText,
            entryDate: now,
          },
        });
      }

      if (cappedCashReceived > 0) {
        await tx.payment.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: purchase.supplierId,
            referenceType: 'purchase_return',
            referenceId: purchase.id,
            direction: 'in',
            method: input.method,
            amountPaisa: cappedCashReceived,
            note: `ক্রয় রিটার্ন নগদ প্রাপ্তি (${purchase.invoiceNo})`,
            paidAt: now,
            recordedBy: actorUserId,
          },
        });
        await tx.cashbookEntry.create({
          data: {
            shopId,
            entryType: 'CASH_IN',
            paymentMethod: input.method,
            amountPaisa: cappedCashReceived,
            categoryLabel: 'ক্রয় রিটার্ন প্রাপ্তি',
            referenceType: 'purchase_return',
            referenceId: purchase.id,
            note: `${purchase.invoiceNo} · ${noteText}`,
            entryAt: now,
            recordedBy: actorUserId,
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'PURCHASE_RETURNED',
        entityType: 'purchase',
        entityId: purchase.id,
        metadata: { totalCreditPaisa, cappedCashReceived },
        ipAddress,
      });

      return { ...updatedPurchase, totalReturnValuePaisa: totalCreditPaisa };
    });
  },
};
