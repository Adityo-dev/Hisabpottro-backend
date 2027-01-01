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
import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import {
  allocateInvoicePayments,
  buildInvoiceFilterWhere,
  computeInvoiceNetSummary,
  loadInvoiceReturnContext,
} from '../../common/utils/invoice.utils';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CollectSalePaymentInput,
  CreateSaleInput,
  SaleReturnInput,
  SalesQueryInput,
} from './sales.schema';

export const salesService = {
  async listSales(shopId: string, query: SalesQueryInput) {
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
                customer: {
                  name: { contains: search, mode: 'insensitive' as const },
                },
              },
              {
                customer: {
                  phone: { contains: normalizedSearch ?? search },
                },
              },
            ],
          }
        : {}),
    };

    const [total, rawItems] = await Promise.all([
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

    const partialReturnIds = rawItems
      .filter((s) => s.status === 'partial_return')
      .map((s) => s.id);

    const [partialSaleItems, returnCtx] = await Promise.all([
      partialReturnIds.length > 0
        ? prisma.saleItem.findMany({
            where: { saleId: { in: partialReturnIds }, deletedAt: null },
          })
        : Promise.resolve([]),
      loadInvoiceReturnContext(prisma, shopId, 'sale_return', partialReturnIds),
    ]);

    const itemsBySaleId = new Map<string, typeof partialSaleItems>();
    for (const item of partialSaleItems) {
      const list = itemsBySaleId.get(item.saleId) ?? [];
      list.push(item);
      itemsBySaleId.set(item.saleId, list);
    }

    const items = rawItems.map((sale) => {
      let duePaisa =
        sale.status === 'void' || sale.status === 'returned'
          ? 0
          : Math.max(0, sale.grandTotalPaisa - sale.paidPaisa);

      if (sale.status === 'partial_return') {
        const net = computeInvoiceNetSummary({
          items: itemsBySaleId.get(sale.id) ?? [],
          subtotalPaisa: sale.subtotalPaisa,
          grandTotalPaisa: sale.grandTotalPaisa,
          paidPaisa: sale.paidPaisa,
          status: sale.status,
          returnMovements: returnCtx.movementsByRefId.get(sale.id) ?? [],
          cashRefundedPaisa: returnCtx.cashRefundByRefId.get(sale.id) ?? 0,
        });
        duePaisa = net.remainingDuePaisa;
      }

      return {
        ...sale,
        duePaisa,
        itemCount: sale._count.items,
      };
    });

    return { items, meta: buildPaginationMeta(query.page, query.limit, total) };
  },

  async getSaleById(shopId: string, saleId: string) {
    const sale = await prisma.sale.findFirst({
      where: { id: saleId, shopId, deletedAt: null },
      include: {
        shop: { select: { id: true, name: true, phone: true, address: true } },
        customer: { select: { id: true, name: true, phone: true } },
        items: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!sale) {
      throw AppError.notFound('বিক্রয় চালান পাওয়া যায়নি');
    }

    const [payments, returnMovements] = await Promise.all([
      prisma.payment.findMany({
        where: {
          shopId,
          referenceType: { in: ['sale', 'sale_return'] },
          referenceId: saleId,
          deletedAt: null,
        },
        orderBy: { paidAt: 'desc' },
      }),
      prisma.stockMovement.findMany({
        where: {
          shopId,
          referenceType: 'sale_return',
          referenceId: saleId,
          deletedAt: null,
        },
        select: { productId: true, variantId: true, quantityDelta: true },
      }),
    ]);

    const cashRefundedPaisa = payments
      .filter((p) => p.referenceType === 'sale_return' && p.direction === 'out')
      .reduce((sum, p) => sum + p.amountPaisa, 0);

    const netSummary = computeInvoiceNetSummary({
      items: sale.items,
      subtotalPaisa: sale.subtotalPaisa,
      grandTotalPaisa: sale.grandTotalPaisa,
      paidPaisa: sale.paidPaisa,
      status: sale.status,
      returnMovements,
      cashRefundedPaisa,
    });

    return {
      ...sale,
      duePaisa: netSummary.remainingDuePaisa,
      returnedValuePaisa: netSummary.returnedValuePaisa,
      cashRefundedPaisa: netSummary.cashRefundedPaisa,
      itemCount: sale.items.length,
      items: sale.items.map((item) => ({
        ...item,
        baseQuantity: Number(item.baseQuantity),
        displayQuantity: Number(item.displayQuantity),
        conversionFactor: Number(item.conversionFactor),
        returnedDisplayQuantity:
          netSummary.itemSummaries.get(item.id)?.returnedDisplayQuantity ?? 0,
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
      const roundToTaka = input.roundToTaka ?? settings?.roundToTaka ?? false;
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

      const { totalPaidPaisa: cappedPaid, allocatedPayments } =
        allocateInvoicePayments({
          payments: input.payments,
          fallbackPaidPaisa: input.paidPaisa,
          fallbackMethod: input.method,
          grandTotalPaisa: totals.grandTotalPaisa,
        });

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
          note: input.note?.trim() || null,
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

      for (const alloc of allocatedPayments) {
        const payment = await tx.payment.create({
          data: {
            shopId,
            partyType: input.customerId ? 'customer' : null,
            partyId: input.customerId ?? null,
            referenceType: 'sale',
            referenceId: sale.id,
            direction: 'in',
            method: alloc.method,
            amountPaisa: alloc.amountPaisa,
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
              creditPaisa: alloc.amountPaisa,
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
            paymentMethod: alloc.method,
            amountPaisa: alloc.amountPaisa,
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

  async collectSalePayment(
    shopId: string,
    actorUserId: string,
    saleId: string,
    input: CollectSalePaymentInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id: saleId, shopId, deletedAt: null },
        include: {
          customer: { select: { id: true, name: true } },
          items: { where: { deletedAt: null } },
        },
      });
      if (!sale) {
        throw AppError.notFound('বিক্রয় চালান পাওয়া যায়নি');
      }
      if (sale.status === 'void' || sale.status === 'returned') {
        throw AppError.conflict('রিটার্ন বা বাতিল চালানে পেমেন্ট আদায় করা যাবে না');
      }

      const returnCtx = await loadInvoiceReturnContext(
        tx,
        shopId,
        'sale_return',
        sale.status === 'partial_return' ? [sale.id] : []
      );
      const netSummary = computeInvoiceNetSummary({
        items: sale.items,
        subtotalPaisa: sale.subtotalPaisa,
        grandTotalPaisa: sale.grandTotalPaisa,
        paidPaisa: sale.paidPaisa,
        status: sale.status,
        returnMovements: returnCtx.movementsByRefId.get(sale.id) ?? [],
        cashRefundedPaisa: returnCtx.cashRefundByRefId.get(sale.id) ?? 0,
      });

      let maxCollectible = netSummary.remainingDuePaisa;
      if (sale.customerId) {
        const ledgerAgg = await tx.ledgerEntry.aggregate({
          where: {
            shopId,
            partyType: 'customer',
            partyId: sale.customerId,
            deletedAt: null,
          },
          _sum: { debitPaisa: true, creditPaisa: true },
        });
        const customerNetDue = Math.max(
          0,
          (ledgerAgg._sum.debitPaisa ?? 0) - (ledgerAgg._sum.creditPaisa ?? 0)
        );
        maxCollectible = Math.min(maxCollectible, customerNetDue);
      }

      if (maxCollectible <= 0) {
        throw AppError.badRequest('এই চালানে কোনো বকেয়া নেই');
      }
      if (input.amountPaisa > maxCollectible) {
        throw AppError.badRequest(
          `বকেয়ার (৳ ${(maxCollectible / 100).toFixed(2)}) চেয়ে বেশি টাকা আদায় করা যাবে না`
        );
      }

      const nextPaid = sale.paidPaisa + input.amountPaisa;
      const nextPaymentStatus = derivePaymentStatus(
        netSummary.netGrandTotalPaisa,
        netSummary.rawNetPaidPaisa + input.amountPaisa
      );
      const now = new Date();
      const noteText =
        input.note?.trim() || `${sale.invoiceNo} বকেয়া পরিশোধ`;

      const updatedSale = await tx.sale.update({
        where: { id: sale.id },
        data: {
          paidPaisa: nextPaid,
          paymentStatus: nextPaymentStatus,
        },
      });

      const payment = await tx.payment.create({
        data: {
          shopId,
          partyType: sale.customerId ? 'customer' : null,
          partyId: sale.customerId,
          referenceType: 'sale',
          referenceId: sale.id,
          direction: 'in',
          method: input.method,
          amountPaisa: input.amountPaisa,
          note: noteText,
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

      if (sale.customerId) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: sale.customerId,
            entryType: 'DUE_COLLECTION',
            debitPaisa: 0,
            creditPaisa: input.amountPaisa,
            referenceType: 'payment',
            referenceId: payment.id,
            note: noteText,
            entryDate: now,
          },
        });
      }

      await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: 'CASH_IN',
          paymentMethod: input.method,
          amountPaisa: input.amountPaisa,
          categoryLabel: 'বাকি আদায়',
          referenceType: 'sale',
          referenceId: sale.id,
          note: `${sale.invoiceNo} · ${sale.customer?.name ?? 'নগদ কাস্টমার'}`,
          entryAt: now,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SALE_DUE_COLLECTED',
        entityType: 'payment',
        entityId: payment.id,
        metadata: {
          saleId: sale.id,
          invoiceNo: sale.invoiceNo,
          amountPaisa: input.amountPaisa,
        },
        ipAddress,
      });

      return { sale: updatedSale, payment };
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
        include: {
          items: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
        },
      });
      if (!sale) {
        throw AppError.notFound('বিক্রয় চালান পাওয়া যায়নি');
      }
      if (sale.status === 'void' || sale.status === 'returned') {
        throw AppError.conflict('এই চালান ইতোমধ্যেই সম্পূর্ণ রিটার্ন বা বাতিল করা হয়েছে');
      }

      const priorCtx = await loadInvoiceReturnContext(
        tx,
        shopId,
        'sale_return',
        [sale.id]
      );
      const priorMovements = priorCtx.movementsByRefId.get(sale.id) ?? [];
      const priorCashRefunded = priorCtx.cashRefundByRefId.get(sale.id) ?? 0;

      const preReturnSummary = computeInvoiceNetSummary({
        items: sale.items,
        subtotalPaisa: sale.subtotalPaisa,
        grandTotalPaisa: sale.grandTotalPaisa,
        paidPaisa: sale.paidPaisa,
        status: sale.status,
        returnMovements: priorMovements,
        cashRefundedPaisa: priorCashRefunded,
      });

      let totalCreditPaisa = 0;
      const now = new Date();
      const noteText =
        input.note?.trim() || `বিক্রি ফেরত (${sale.invoiceNo})`;
      const newReturnByItem = new Map<string, number>();

      for (const reqLine of input.lines) {
        const saleItem = sale.items.find((i) => i.id === reqLine.saleItemId);
        if (!saleItem) {
          throw AppError.badRequest('রিটার্ন আইটেমটি এই চালানে নেই');
        }
        const origQty = Number(saleItem.displayQuantity);
        const alreadyReturned =
          preReturnSummary.itemSummaries.get(saleItem.id)
            ?.returnedDisplayQuantity ?? 0;
        const pendingAdd = newReturnByItem.get(saleItem.id) ?? 0;
        const remainingReturnable = Math.max(
          0,
          origQty - alreadyReturned - pendingAdd
        );
        if (reqLine.returnQuantity > remainingReturnable) {
          throw AppError.badRequest(
            `${saleItem.productName}-এর সর্বোচ্চ ${remainingReturnable} ${saleItem.unitName} ফেরত দেওয়া যাবে`
          );
        }
        newReturnByItem.set(
          saleItem.id,
          pendingAdd + reqLine.returnQuantity
        );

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
            note: noteText,
            createdBy: actorUserId,
            createdAt: now,
          },
        });
      }

      const maxCashRefund = Math.min(
        totalCreditPaisa,
        Math.max(0, totalCreditPaisa - preReturnSummary.remainingDuePaisa)
      );
      if (input.refundPaisa > maxCashRefund) {
        throw AppError.badRequest(
          preReturnSummary.remainingDuePaisa > 0
            ? `বকেয়া সমন্বয়ের পর সর্বোচ্চ ৳ ${(maxCashRefund / 100).toFixed(2)} নগদ ফেরত দেওয়া যাবে`
            : `রিটার্ন মূল্যের (৳ ${(totalCreditPaisa / 100).toFixed(2)}) বেশি নগদ ফেরত দেওয়া যাবে না`
        );
      }

      const isFullReturn = sale.items.every((item) => {
        const origQty = Number(item.displayQuantity);
        const returned =
          (preReturnSummary.itemSummaries.get(item.id)
            ?.returnedDisplayQuantity ?? 0) +
          (newReturnByItem.get(item.id) ?? 0);
        return returned >= origQty - 1e-6;
      });

      const cappedCashRefund = input.refundPaisa;
      const netGrandAfterReturn = isFullReturn
        ? 0
        : Math.max(0, preReturnSummary.netGrandTotalPaisa - totalCreditPaisa);
      const netPaidAfterReturn = Math.max(
        0,
        preReturnSummary.rawNetPaidPaisa - cappedCashRefund
      );
      const nextPaymentStatus = derivePaymentStatus(
        netGrandAfterReturn,
        netPaidAfterReturn
      );

      const updatedSale = await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: isFullReturn ? 'returned' : 'partial_return',
          paymentStatus: nextPaymentStatus,
        },
      });

      if (sale.customerId && totalCreditPaisa > 0) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: sale.customerId,
            entryType: 'SALE_RETURN_CREDIT',
            debitPaisa: cappedCashRefund,
            creditPaisa: totalCreditPaisa,
            referenceType: 'sale_return',
            referenceId: sale.id,
            note: noteText,
            entryDate: now,
          },
        });
      }

      if (cappedCashRefund > 0) {
        await tx.payment.create({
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
            referenceType: 'sale_return',
            referenceId: sale.id,
            note: `${sale.invoiceNo} · ${noteText}`,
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

      return { ...updatedSale, totalReturnValuePaisa: totalCreditPaisa };
    });
  },
};
