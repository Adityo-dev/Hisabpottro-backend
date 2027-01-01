import type { PaymentMethod } from '@prisma/client';
import {
  endOfDay,
  format,
  startOfDay,
  startOfMonth,
  subDays,
  subMonths,
} from 'date-fns';
import { Decimal } from 'decimal.js';

import { calculateStockValuePaisa } from '../../common/utils/calculations/inventory.calculation';
import { calculateDueAmountPaisa } from '../../common/utils/calculations/payment.calculation';
import {
  calculateGrossProfitPaisa,
  calculateNetProfitPaisa,
  calculateProfitMarginPercent,
} from '../../common/utils/calculations/profit.calculation';
import { roundToPaisa } from '../../common/utils/calculations/sales.calculation';
import {
  type ExtendedDatePreset,
  getPresetDateRange,
  resolveDateRange,
} from '../../common/utils/dateRange.utils';
import {
  computeInvoiceNetSummary,
  loadInvoiceReturnContext,
} from '../../common/utils/invoice.utils';
import { prisma } from '../../config/prisma';
import type { ProfitLossQueryInput } from './reports.schema';

const ALL_PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'card',
  'other',
];

interface SaleAggregationInput {
  readonly id?: string;
  readonly subtotalPaisa?: number;
  readonly grandTotalPaisa: number;
  readonly paidPaisa: number;
  readonly status?: string;
  readonly items: readonly {
    readonly id?: string;
    readonly productId: string;
    readonly variantId?: string | null;
    readonly productName: string;
    readonly baseQuantity: Decimal | number;
    readonly displayQuantity?: Decimal | number;
    readonly conversionFactor?: Decimal | number;
    readonly costPricePaisa?: number;
    readonly netTotalPaisa: number;
    readonly product?: { readonly baseUnit: string } | null;
  }[];
}

type ReturnCtx = Awaited<ReturnType<typeof loadInvoiceReturnContext>>;

async function fetchSaleReturnContextIfNeeded(
  shopId: string,
  sales: readonly { readonly id?: string; readonly status?: string }[]
): Promise<ReturnCtx | undefined> {
  const partialIds = sales
    .filter((s): s is { readonly id: string; readonly status: string } =>
      Boolean(s.id && s.status === 'partial_return')
    )
    .map((s) => s.id);
  if (partialIds.length === 0) return undefined;
  return loadInvoiceReturnContext(prisma, shopId, 'sale_return', partialIds);
}

function getEffectiveSaleStats(
  sale: SaleAggregationInput,
  returnCtx?: ReturnCtx
) {
  if (
    sale.id &&
    sale.status === 'partial_return' &&
    returnCtx &&
    sale.items.every((i) => i.id !== undefined && i.displayQuantity !== undefined)
  ) {
    const net = computeInvoiceNetSummary({
      items: sale.items.map((i) => ({
        id: i.id!,
        productId: i.productId,
        variantId: i.variantId ?? null,
        baseQuantity: i.baseQuantity,
        displayQuantity: i.displayQuantity!,
        conversionFactor: i.conversionFactor ?? 1,
        netTotalPaisa: i.netTotalPaisa,
      })),
      subtotalPaisa: sale.subtotalPaisa ?? sale.grandTotalPaisa,
      grandTotalPaisa: sale.grandTotalPaisa,
      paidPaisa: sale.paidPaisa,
      status: sale.status,
      returnMovements: returnCtx.movementsByRefId.get(sale.id) ?? [],
      cashRefundedPaisa: returnCtx.cashRefundByRefId.get(sale.id) ?? 0,
    });
    return net;
  }
  return null;
}

function aggregateSalesPerformance(
  sales: readonly SaleAggregationInput[],
  returnCtx?: ReturnCtx
) {
  let totalSalesPaisa = 0;
  let totalCollectedPaisa = 0;
  let totalDuePaisa = 0;
  let totalCogsPaisa = 0;

  const productPerformanceMap = new Map<
    string,
    {
      productId: string;
      productName: string;
      baseUnit: string;
      quantitySold: number;
      revenuePaisa: number;
      cogsPaisa: number;
    }
  >();

  for (const sale of sales) {
    const netSummary = getEffectiveSaleStats(sale, returnCtx);
    if (netSummary) {
      totalSalesPaisa += netSummary.netGrandTotalPaisa;
      totalCollectedPaisa += netSummary.netCollectedPaisa;
      totalDuePaisa += netSummary.remainingDuePaisa;
    } else {
      totalSalesPaisa += sale.grandTotalPaisa;
      totalCollectedPaisa += Math.min(sale.paidPaisa, sale.grandTotalPaisa);
      totalDuePaisa += calculateDueAmountPaisa(
        sale.grandTotalPaisa,
        sale.paidPaisa
      );
    }

    for (const item of sale.items) {
      const itemNet = netSummary?.itemSummaries.get(item.id ?? '');
      const qty = Math.max(
        0,
        itemNet ? itemNet.netBaseQuantity : Number(item.baseQuantity)
      );
      const itemRevenue = itemNet ? itemNet.netRevenuePaisa : item.netTotalPaisa;
      const itemCogs = roundToPaisa(
        new Decimal(Math.max(0, item.costPricePaisa ?? 0)).mul(qty)
      );
      totalCogsPaisa += itemCogs;

      const existing = productPerformanceMap.get(item.productId);
      if (existing) {
        existing.quantitySold = new Decimal(existing.quantitySold)
          .plus(qty)
          .toDecimalPlaces(4)
          .toNumber();
        existing.revenuePaisa += itemRevenue;
        existing.cogsPaisa += itemCogs;
      } else {
        productPerformanceMap.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          baseUnit: item.product?.baseUnit ?? 'পিস',
          quantitySold: qty,
          revenuePaisa: itemRevenue,
          cogsPaisa: itemCogs,
        });
      }
    }
  }

  return {
    totalSalesPaisa,
    totalCollectedPaisa,
    totalDuePaisa,
    totalCogsPaisa,
    productPerformanceMap,
  };
}

function summarizeExpensesByCategory(
  expenses: readonly {
    readonly categoryId: string;
    readonly amountPaisa: number;
    readonly category: { readonly name: string };
  }[]
) {
  let totalExpensesPaisa = 0;
  const map = new Map<
    string,
    {
      categoryId: string;
      categoryName: string;
      amountPaisa: number;
      count: number;
    }
  >();

  for (const exp of expenses) {
    totalExpensesPaisa += exp.amountPaisa;
    const existing = map.get(exp.categoryId);
    if (existing) {
      existing.amountPaisa += exp.amountPaisa;
      existing.count += 1;
    } else {
      map.set(exp.categoryId, {
        categoryId: exp.categoryId,
        categoryName: exp.category.name,
        amountPaisa: exp.amountPaisa,
        count: 1,
      });
    }
  }

  return {
    totalExpensesPaisa,
    expenseByCategory: Array.from(map.values()).sort(
      (a, b) => b.amountPaisa - a.amountPaisa
    ),
  };
}

function summarizePaymentMethods(
  paymentsGrouped: readonly {
    readonly method: PaymentMethod;
    readonly direction: string;
    readonly _sum: { readonly amountPaisa: number | null };
    readonly _count: { readonly _all: number };
  }[]
) {
  const map = new Map<
    PaymentMethod,
    {
      method: PaymentMethod;
      inPaisa: number;
      outPaisa: number;
      netPaisa: number;
      count: number;
    }
  >();

  for (const row of paymentsGrouped) {
    const entry = map.get(row.method) ?? {
      method: row.method,
      inPaisa: 0,
      outPaisa: 0,
      netPaisa: 0,
      count: 0,
    };
    const amt = row._sum.amountPaisa ?? 0;
    entry.count += row._count._all;
    if (row.direction === 'in') {
      entry.inPaisa += amt;
      entry.netPaisa += amt;
    } else {
      entry.outPaisa += amt;
      entry.netPaisa -= amt;
    }
    map.set(row.method, entry);
  }

  return Array.from(map.values());
}

async function computePeriodFinancials(
  shopId: string,
  start: Date,
  end: Date
) {
  const [sales, purchasesAgg, expenses, paymentsGrouped, returnCount] =
    await Promise.all([
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
        select: {
          id: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              productName: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              costPricePaisa: true,
              netTotalPaisa: true,
              product: { select: { baseUnit: true } },
            },
          },
        },
      }),
      prisma.purchase.aggregate({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          purchasedAt: { gte: start, lte: end },
        },
        _sum: { grandTotalPaisa: true, paidPaisa: true },
        _count: { _all: true },
      }),
      prisma.expense.findMany({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: start, lte: end },
        },
        select: {
          categoryId: true,
          amountPaisa: true,
          category: { select: { name: true } },
        },
      }),
      prisma.payment.groupBy({
        by: ['method', 'direction'],
        where: {
          shopId,
          deletedAt: null,
          paidAt: { gte: start, lte: end },
        },
        _sum: { amountPaisa: true },
        _count: { _all: true },
      }),
      prisma.sale.count({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['returned', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
      }),
    ]);

  const saleReturnCtx = await fetchSaleReturnContextIfNeeded(shopId, sales);
  const {
    totalSalesPaisa,
    totalCollectedPaisa,
    totalDuePaisa,
    totalCogsPaisa,
    productPerformanceMap,
  } = aggregateSalesPerformance(sales, saleReturnCtx);

  const { totalExpensesPaisa, expenseByCategory } =
    summarizeExpensesByCategory(expenses);

  const grossProfitPaisa = calculateGrossProfitPaisa(
    totalSalesPaisa,
    totalCogsPaisa
  );
  const netProfitPaisa = calculateNetProfitPaisa(
    grossProfitPaisa,
    totalExpensesPaisa
  );

  const purchasesTotalPaisa = purchasesAgg._sum.grandTotalPaisa ?? 0;
  const purchasesPaidPaisa = Math.min(
    purchasesTotalPaisa,
    purchasesAgg._sum.paidPaisa ?? 0
  );
  const purchasesDuePaisa = Math.max(0, purchasesTotalPaisa - purchasesPaidPaisa);

  const topSellingProducts = Array.from(productPerformanceMap.values())
    .map((item) => ({
      productId: item.productId,
      productName: item.productName,
      baseUnit: item.baseUnit,
      quantitySold: item.quantitySold,
      revenuePaisa: item.revenuePaisa,
      grossProfitPaisa: calculateGrossProfitPaisa(
        item.revenuePaisa,
        item.cogsPaisa
      ),
    }))
    .sort((a, b) => b.revenuePaisa - a.revenuePaisa)
    .slice(0, 15);

  const paymentMethodBreakdown = summarizePaymentMethods(paymentsGrouped).map(
    (pm) => ({
      method: pm.method,
      inPaisa: pm.inPaisa,
      outPaisa: pm.outPaisa,
      netPaisa: pm.netPaisa,
    })
  );

  return {
    range: {
      startDate: start.toISOString(),
      endDate: end.toISOString(),
    },
    salesCount: sales.length,
    returnCount,
    totalSalesPaisa,
    totalCollectedPaisa,
    totalDuePaisa,
    totalPurchasesPaisa: purchasesTotalPaisa,
    purchasesPaidPaisa,
    purchasesDuePaisa,
    purchasesCount: purchasesAgg._count._all,
    totalCogsPaisa,
    grossProfitPaisa,
    totalExpensesPaisa,
    expenseCount: expenses.length,
    netProfitPaisa,
    profitMarginPercent: calculateProfitMarginPercent(
      netProfitPaisa,
      totalSalesPaisa
    ),
    expenseByCategory: expenseByCategory.map((c) => ({
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      amountPaisa: c.amountPaisa,
      count: c.count,
    })),
    topSellingProducts,
    paymentMethodBreakdown,
  };
}

export interface ProductRankingOptions {
  readonly preset?: ExtendedDatePreset;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly order?: 'top' | 'bottom';
  readonly sortBy?: 'quantity' | 'revenue' | 'profit';
  readonly includeZeroSales?: boolean;
  readonly limit?: number;
}

export const reportsService = {
  async getDashboardSummary(shopId: string, preset: ExtendedDatePreset) {
    const now = new Date();
    const { start, end } = getPresetDateRange(preset, now);
    const chartStart = startOfDay(subDays(now, 6));
    const chartEnd = endOfDay(now);

    const [
      periodSales,
      periodPurchasesAgg,
      periodExpensesAgg,
      chartSales,
      chartExpenses,
      cashbookGrouped,
      customerLedgerGrouped,
      supplierLedgerGrouped,
      products,
      stockGrouped,
      customers,
      recentSales,
      recentPurchases,
      recentExpenses,
      recentMovements,
    ] = await Promise.all([
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
        select: {
          id: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              costPricePaisa: true,
              netTotalPaisa: true,
            },
          },
        },
      }),
      prisma.purchase.aggregate({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          purchasedAt: { gte: start, lte: end },
        },
        _sum: { grandTotalPaisa: true },
        _count: { id: true },
      }),
      prisma.expense.aggregate({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: start, lte: end },
        },
        _sum: { amountPaisa: true },
        _count: { id: true },
      }),
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: chartStart, lte: chartEnd },
        },
        select: {
          id: true,
          soldAt: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              netTotalPaisa: true,
            },
          },
        },
      }),
      prisma.expense.findMany({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: chartStart, lte: chartEnd },
        },
        select: { spentAt: true, amountPaisa: true },
      }),
      prisma.cashbookEntry.groupBy({
        by: ['paymentMethod', 'entryType'],
        where: { shopId, deletedAt: null },
        _sum: { amountPaisa: true },
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'customer', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'supplier', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
      prisma.product.findMany({
        where: { shopId, deletedAt: null, status: 'active' },
        select: {
          id: true,
          name: true,
          sku: true,
          baseUnit: true,
          minStock: true,
          purchasePricePaisa: true,
          sellingPricePaisa: true,
        },
      }),
      prisma.stockMovement.groupBy({
        by: ['productId'],
        where: { shopId, deletedAt: null },
        _sum: { quantityDelta: true },
      }),
      prisma.customer.findMany({
        where: { shopId, deletedAt: null },
        select: { id: true, name: true, phone: true },
      }),
      prisma.sale.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { soldAt: 'desc' },
        take: 5,
        select: {
          id: true,
          invoiceNo: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          paymentStatus: true,
          soldAt: true,
          customer: { select: { name: true } },
        },
      }),
      prisma.purchase.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { purchasedAt: 'desc' },
        take: 5,
        select: {
          id: true,
          invoiceNo: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          paymentStatus: true,
          purchasedAt: true,
          supplier: { select: { companyName: true } },
        },
      }),
      prisma.expense.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { spentAt: 'desc' },
        take: 5,
        select: {
          id: true,
          title: true,
          amountPaisa: true,
          paymentMethod: true,
          spentAt: true,
          category: { select: { name: true } },
        },
      }),
      prisma.stockMovement.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          movementType: true,
          quantityDelta: true,
          createdAt: true,
          product: { select: { name: true, baseUnit: true } },
        },
      }),
    ]);

    const dashReturnCtx = await fetchSaleReturnContextIfNeeded(shopId, [
      ...periodSales,
      ...chartSales,
    ]);

    let periodSalesPaisa = 0;
    let periodCollectedPaisa = 0;
    let periodDueSalesPaisa = 0;
    let periodCogsPaisa = 0;

    for (const sale of periodSales) {
      const net = getEffectiveSaleStats(
        {
          ...sale,
          items: sale.items.map((i) => ({ ...i, productName: '' })),
        },
        dashReturnCtx
      );
      if (net) {
        periodSalesPaisa += net.netGrandTotalPaisa;
        periodCollectedPaisa += net.netCollectedPaisa;
        periodDueSalesPaisa += net.remainingDuePaisa;
      } else {
        periodSalesPaisa += sale.grandTotalPaisa;
        periodCollectedPaisa += Math.min(sale.paidPaisa, sale.grandTotalPaisa);
        periodDueSalesPaisa += calculateDueAmountPaisa(
          sale.grandTotalPaisa,
          sale.paidPaisa
        );
      }
      for (const item of sale.items) {
        const netItem = net?.itemSummaries.get(item.id);
        const qty = netItem ? netItem.netBaseQuantity : Number(item.baseQuantity);
        periodCogsPaisa += roundToPaisa(
          new Decimal(Math.max(0, item.costPricePaisa)).mul(Math.max(0, qty))
        );
      }
    }

    const periodPurchasesPaisa = periodPurchasesAgg._sum.grandTotalPaisa ?? 0;
    const periodExpensesPaisa = periodExpensesAgg._sum.amountPaisa ?? 0;
    const periodGrossProfitPaisa = calculateGrossProfitPaisa(
      periodSalesPaisa,
      periodCogsPaisa
    );
    const periodNetProfitPaisa = calculateNetProfitPaisa(
      periodGrossProfitPaisa,
      periodExpensesPaisa
    );
    const profitMarginPercent = calculateProfitMarginPercent(
      periodNetProfitPaisa,
      periodSalesPaisa
    );

    const cashAccounts: Record<PaymentMethod, number> = {
      cash: 0,
      bkash: 0,
      nagad: 0,
      rocket: 0,
      bank: 0,
      card: 0,
      other: 0,
    };
    for (const row of cashbookGrouped) {
      const amount = row._sum.amountPaisa ?? 0;
      const signed = row.entryType === 'CASH_OUT' ? -amount : amount;
      cashAccounts[row.paymentMethod] += signed;
    }
    const totalCashPaisa = ALL_PAYMENT_METHODS.reduce(
      (sum, method) => sum + cashAccounts[method],
      0
    );

    const customerMap = new Map(customers.map((c) => [c.id, c]));
    let customerReceivablesPaisa = 0;
    const topDueEntries: Array<{
      readonly customerId: string;
      readonly name: string;
      readonly phone: string;
      readonly duePaisa: number;
    }> = [];

    for (const row of customerLedgerGrouped) {
      const due = (row._sum.debitPaisa ?? 0) - (row._sum.creditPaisa ?? 0);
      if (due > 0) {
        customerReceivablesPaisa += due;
        const customer = customerMap.get(row.partyId);
        if (customer) {
          topDueEntries.push({
            customerId: customer.id,
            name: customer.name,
            phone: customer.phone,
            duePaisa: due,
          });
        }
      }
    }
    const topCustomerDues = topDueEntries
      .sort((a, b) => b.duePaisa - a.duePaisa)
      .slice(0, 8);

    let supplierPayablesPaisa = 0;
    for (const row of supplierLedgerGrouped) {
      const payable =
        (row._sum.creditPaisa ?? 0) - (row._sum.debitPaisa ?? 0);
      if (payable > 0) {
        supplierPayablesPaisa += payable;
      }
    }

    const stockMap = new Map<string, number>();
    for (const row of stockGrouped) {
      stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
    }

    let lowStockCount = 0;
    let outOfStockCount = 0;
    let inventoryValuationPaisa = 0;
    const lowStockProductsList: Array<{
      readonly id: string;
      readonly name: string;
      readonly sku: string;
      readonly baseUnit: string;
      readonly currentStock: number;
      readonly minStock: number;
      readonly sellingPricePaisa: number;
    }> = [];

    for (const product of products) {
      const qty = stockMap.get(product.id) ?? 0;
      const minStock = Number(product.minStock);
      inventoryValuationPaisa += calculateStockValuePaisa(
        qty,
        product.purchasePricePaisa
      );
      if (qty <= 0) {
        outOfStockCount += 1;
      }
      if (qty <= minStock) {
        lowStockCount += 1;
        lowStockProductsList.push({
          id: product.id,
          name: product.name,
          sku: product.sku,
          baseUnit: product.baseUnit,
          currentStock: qty,
          minStock,
          sellingPricePaisa: product.sellingPricePaisa,
        });
      }
    }
    const lowStockProducts = lowStockProductsList
      .sort((a, b) => a.currentStock - b.currentStock)
      .slice(0, 8);

    const salesByDate = new Map<string, number>();
    for (const s of chartSales) {
      const key = format(s.soldAt, 'yyyy-MM-dd');
      const net = getEffectiveSaleStats(
        {
          ...s,
          items: s.items.map((i) => ({ ...i, productName: '' })),
        },
        dashReturnCtx
      );
      const amount = net ? net.netGrandTotalPaisa : s.grandTotalPaisa;
      salesByDate.set(key, (salesByDate.get(key) ?? 0) + amount);
    }
    const expensesByDate = new Map<string, number>();
    for (const e of chartExpenses) {
      const key = format(e.spentAt, 'yyyy-MM-dd');
      expensesByDate.set(key, (expensesByDate.get(key) ?? 0) + e.amountPaisa);
    }

    const chartPoints = Array.from({ length: 7 }, (_, index) => {
      const d = subDays(now, 6 - index);
      const dateKey = format(d, 'yyyy-MM-dd');
      return {
        dateKey,
        label: format(d, 'dd/MM'),
        salesPaisa: salesByDate.get(dateKey) ?? 0,
        expensesPaisa: expensesByDate.get(dateKey) ?? 0,
      };
    });

    const recentTransactions = [
      ...recentSales.map((s) => ({
        id: s.id,
        type: 'sale' as const,
        title: s.invoiceNo,
        subtitle: s.customer?.name ?? 'ওয়াক-ইন কাস্টমার',
        amountPaisa: s.grandTotalPaisa,
        status: s.paymentStatus,
        occurredAt: s.soldAt,
      })),
      ...recentPurchases.map((p) => ({
        id: p.id,
        type: 'purchase' as const,
        title: p.invoiceNo,
        subtitle: p.supplier.companyName,
        amountPaisa: p.grandTotalPaisa,
        status: p.paymentStatus,
        occurredAt: p.purchasedAt,
      })),
      ...recentExpenses.map((e) => ({
        id: e.id,
        type: 'expense' as const,
        title: e.title,
        subtitle: e.category.name,
        amountPaisa: e.amountPaisa,
        status: e.paymentMethod,
        paymentMethod: e.paymentMethod,
        occurredAt: e.spentAt,
      })),
    ]
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, 10);

    const recentActivity = recentMovements.map((mv) => ({
      id: mv.id,
      movementType: mv.movementType,
      quantityDelta: Number(mv.quantityDelta),
      productName: mv.product.name,
      baseUnit: mv.product.baseUnit,
      createdAt: mv.createdAt,
    }));

    return {
      preset,
      range: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      periodSalesPaisa,
      periodSalesCount: periodSales.length,
      periodCollectedPaisa,
      periodDueSalesPaisa,
      periodPurchasesPaisa,
      periodExpensesPaisa,
      periodCogsPaisa,
      periodGrossProfitPaisa,
      periodNetProfitPaisa,
      profitMarginPercent,
      totalCashPaisa,
      cashAccounts,
      customerReceivablesPaisa,
      supplierPayablesPaisa,
      totalProductsCount: products.length,
      lowStockCount,
      outOfStockCount,
      inventoryValuationPaisa,
      chartPoints,
      lowStockProducts,
      topCustomerDues,
      recentTransactions,
      recentActivity,
    };
  },

  async getProductSalesRanking(
    shopId: string,
    options: ProductRankingOptions = {}
  ) {
    const order = options.order ?? 'top';
    const sortBy = options.sortBy ?? 'quantity';
    const includeZeroSales = options.includeZeroSales ?? order === 'bottom';
    const limit = Math.min(Math.max(options.limit ?? 5, 1), 25);
    const { start, end } = resolveDateRange({
      preset: options.preset ?? 'all',
      startDate: options.startDate,
      endDate: options.endDate,
    });

    const [sales, activeProducts] = await Promise.all([
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
        select: {
          id: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              productName: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              costPricePaisa: true,
              netTotalPaisa: true,
              product: { select: { baseUnit: true } },
            },
          },
        },
      }),
      order === 'bottom'
        ? prisma.product.findMany({
            where: { shopId, deletedAt: null, status: 'active' },
            select: { id: true, name: true, baseUnit: true },
            orderBy: { name: 'asc' },
          })
        : Promise.resolve([]),
    ]);

    const rankReturnCtx = await fetchSaleReturnContextIfNeeded(shopId, sales);
    const { productPerformanceMap } = aggregateSalesPerformance(
      sales,
      rankReturnCtx
    );
    const soldRows = Array.from(productPerformanceMap.values())
      .filter((item) => item.quantitySold > 0)
      .map((item) => ({
        productId: item.productId,
        productName: item.productName,
        baseUnit: item.baseUnit,
        soldBaseQty: item.quantitySold,
        revenuePaisa: item.revenuePaisa,
        costPaisa: item.cogsPaisa,
        profitPaisa: item.revenuePaisa - item.cogsPaisa,
      }));

    const compareRows = (
      a: (typeof soldRows)[number],
      b: (typeof soldRows)[number]
    ): number => {
      const dir = order === 'bottom' ? 1 : -1;
      if (sortBy === 'revenue') {
        return (
          dir * (a.revenuePaisa - b.revenuePaisa) ||
          dir * (a.soldBaseQty - b.soldBaseQty)
        );
      }
      if (sortBy === 'profit') {
        return (
          dir * (a.profitPaisa - b.profitPaisa) ||
          dir * (a.revenuePaisa - b.revenuePaisa)
        );
      }
      return (
        dir * (a.soldBaseQty - b.soldBaseQty) ||
        dir * (a.revenuePaisa - b.revenuePaisa)
      );
    };

    const sortedSold = [...soldRows].sort(compareRows);
    const unsoldProducts = activeProducts
      .filter((p) => (productPerformanceMap.get(p.id)?.quantitySold ?? 0) <= 0)
      .map((p) => ({
        productId: p.id,
        productName: p.name,
        baseUnit: p.baseUnit,
        soldBaseQty: 0,
        revenuePaisa: 0,
        costPaisa: 0,
        profitPaisa: 0,
      }));

    const ranked =
      order === 'bottom' && includeZeroSales
        ? [...unsoldProducts, ...sortedSold]
        : sortedSold;

    return {
      range: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      order,
      sortBy,
      totalActiveProducts: activeProducts.length,
      soldProductCount: sortedSold.length,
      unsoldProductCount: unsoldProducts.length,
      unsoldSample: unsoldProducts.slice(0, limit),
      lowestSoldNonZero:
        order === 'bottom' ? sortedSold.slice(0, limit) : [],
      items: ranked.slice(0, limit),
    };
  },

  async getTopSellingProducts(
    shopId: string,
    preset: ExtendedDatePreset,
    sortBy: 'quantity' | 'revenue' = 'quantity',
    limit = 5
  ) {
    const result = await reportsService.getProductSalesRanking(shopId, {
      preset,
      order: 'top',
      sortBy,
      includeZeroSales: false,
      limit,
    });
    return result.items;
  },

  async getReportsOverview(shopId: string, preset: ExtendedDatePreset) {
    const now = new Date();
    const { start, end } = getPresetDateRange(preset, now);
    const chartWindowStart =
      preset === 'year'
        ? startOfMonth(subMonths(now, 5))
        : startOfDay(subDays(now, preset === 'month' ? 9 : 6));
    const chartWindowEnd = endOfDay(now);

    const [
      sales,
      purchasesAgg,
      expenses,
      paymentsGrouped,
      chartSales,
      chartExpenses,
      products,
      stockGrouped,
      customers,
      customerLedgerGrouped,
      suppliers,
      supplierLedgerGrouped,
    ] = await Promise.all([
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
        select: {
          id: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              productName: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              costPricePaisa: true,
              netTotalPaisa: true,
              product: { select: { baseUnit: true } },
            },
          },
        },
      }),
      prisma.purchase.aggregate({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          purchasedAt: { gte: start, lte: end },
        },
        _sum: { grandTotalPaisa: true, paidPaisa: true },
        _count: { _all: true },
      }),
      prisma.expense.findMany({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: start, lte: end },
        },
        select: {
          categoryId: true,
          amountPaisa: true,
          category: { select: { name: true } },
        },
      }),
      prisma.payment.groupBy({
        by: ['method', 'direction'],
        where: {
          shopId,
          deletedAt: null,
          paidAt: { gte: start, lte: end },
        },
        _sum: { amountPaisa: true },
        _count: { _all: true },
      }),
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: chartWindowStart, lte: chartWindowEnd },
        },
        select: {
          id: true,
          soldAt: true,
          subtotalPaisa: true,
          grandTotalPaisa: true,
          paidPaisa: true,
          status: true,
          items: {
            where: { deletedAt: null },
            select: {
              id: true,
              productId: true,
              variantId: true,
              baseQuantity: true,
              displayQuantity: true,
              conversionFactor: true,
              netTotalPaisa: true,
            },
          },
        },
      }),
      prisma.expense.findMany({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: chartWindowStart, lte: chartWindowEnd },
        },
        select: { spentAt: true, amountPaisa: true },
      }),
      prisma.product.findMany({
        where: { shopId, deletedAt: null, status: 'active' },
        select: {
          id: true,
          name: true,
          baseUnit: true,
          minStock: true,
          purchasePricePaisa: true,
        },
      }),
      prisma.stockMovement.groupBy({
        by: ['productId'],
        where: { shopId, deletedAt: null },
        _sum: { quantityDelta: true },
      }),
      prisma.customer.findMany({
        where: { shopId, deletedAt: null },
        select: { id: true, name: true, phone: true },
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'customer', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
      prisma.supplier.findMany({
        where: { shopId, deletedAt: null },
        select: { id: true, name: true, companyName: true },
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'supplier', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
    ]);

    const overviewReturnCtx = await fetchSaleReturnContextIfNeeded(shopId, [
      ...sales,
      ...chartSales,
    ]);
    const {
      totalSalesPaisa,
      totalCollectedPaisa,
      totalDuePaisa,
      totalCogsPaisa,
      productPerformanceMap,
    } = aggregateSalesPerformance(sales, overviewReturnCtx);

    const { totalExpensesPaisa, expenseByCategory } =
      summarizeExpensesByCategory(expenses);

    const grossProfitPaisa = calculateGrossProfitPaisa(
      totalSalesPaisa,
      totalCogsPaisa
    );
    const netProfitPaisa = calculateNetProfitPaisa(
      grossProfitPaisa,
      totalExpensesPaisa
    );
    const grossMarginPercent = calculateProfitMarginPercent(
      grossProfitPaisa,
      totalSalesPaisa
    );
    const netMarginPercent = calculateProfitMarginPercent(
      netProfitPaisa,
      totalSalesPaisa
    );

    const purchasesTotalPaisa = purchasesAgg._sum.grandTotalPaisa ?? 0;
    const purchasesPaidPaisa = Math.min(
      purchasesTotalPaisa,
      purchasesAgg._sum.paidPaisa ?? 0
    );
    const purchasesDuePaisa = Math.max(
      0,
      purchasesTotalPaisa - purchasesPaidPaisa
    );

    const chartKeyFormat = preset === 'year' ? 'yyyy-MM' : 'yyyy-MM-dd';
    const chartSalesMap = new Map<string, number>();
    for (const s of chartSales) {
      const k = format(s.soldAt, chartKeyFormat);
      const net = getEffectiveSaleStats(
        {
          ...s,
          items: s.items.map((i) => ({ ...i, productName: '' })),
        },
        overviewReturnCtx
      );
      const amount = net ? net.netGrandTotalPaisa : s.grandTotalPaisa;
      chartSalesMap.set(k, (chartSalesMap.get(k) ?? 0) + amount);
    }
    const chartExpMap = new Map<string, number>();
    for (const e of chartExpenses) {
      const k = format(e.spentAt, chartKeyFormat);
      chartExpMap.set(k, (chartExpMap.get(k) ?? 0) + e.amountPaisa);
    }

    const bucketCount = preset === 'year' ? 6 : preset === 'month' ? 10 : 7;
    const chartSeries = Array.from({ length: bucketCount }, (_, idx) => {
      const offset = bucketCount - 1 - idx;
      const d =
        preset === 'year'
          ? startOfMonth(subMonths(now, offset))
          : subDays(now, offset);
      const dateKey = format(d, chartKeyFormat);
      return {
        dateKey,
        isoDate: d.toISOString(),
        isToday: offset === 0,
        salesPaisa: chartSalesMap.get(dateKey) ?? 0,
        expensePaisa: chartExpMap.get(dateKey) ?? 0,
      };
    });

    const bestSellingProducts = Array.from(productPerformanceMap.values())
      .map((item) => ({
        productId: item.productId,
        productName: item.productName,
        baseUnit: item.baseUnit,
        soldBaseQty: item.quantitySold,
        revenuePaisa: item.revenuePaisa,
        costPaisa: item.cogsPaisa,
        profitPaisa: item.revenuePaisa - item.cogsPaisa,
      }))
      .sort((a, b) => b.revenuePaisa - a.revenuePaisa)
      .slice(0, 15);

    const stockMap = new Map<string, number>();
    for (const row of stockGrouped) {
      stockMap.set(row.productId, Number(row._sum.quantityDelta ?? 0));
    }

    const lowStockProducts = products
      .map((p) => {
        const currentStock = stockMap.get(p.id) ?? 0;
        const minStock = Number(p.minStock);
        const deficit = Math.max(1, minStock - currentStock);
        return {
          productId: p.id,
          productName: p.name,
          baseUnit: p.baseUnit,
          currentStock,
          minStock,
          reorderCostPaisa: Math.round(deficit * p.purchasePricePaisa),
        };
      })
      .filter((p) => p.currentStock <= p.minStock)
      .sort((a, b) => a.currentStock - b.currentStock)
      .slice(0, 20);

    const expenseCategories = expenseByCategory.map((cat) => ({
      categoryId: cat.categoryId,
      categoryName: cat.categoryName,
      totalPaisa: cat.amountPaisa,
      count: cat.count,
    }));

    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const customerDues = customerLedgerGrouped
      .map((row) => {
        const due = (row._sum.debitPaisa ?? 0) - (row._sum.creditPaisa ?? 0);
        const c = customerMap.get(row.partyId);
        if (!c || due <= 0) return null;
        return {
          id: c.id,
          name: c.name,
          subtitle: c.phone,
          balancePaisa: due,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .sort((a, b) => b.balancePaisa - a.balancePaisa)
      .slice(0, 20);

    const supplierMap = new Map(suppliers.map((s) => [s.id, s]));
    const supplierPayables = supplierLedgerGrouped
      .map((row) => {
        const payable =
          (row._sum.creditPaisa ?? 0) - (row._sum.debitPaisa ?? 0);
        const s = supplierMap.get(row.partyId);
        if (!s || payable <= 0) return null;
        return {
          id: s.id,
          name: s.companyName,
          subtitle: s.name,
          balancePaisa: payable,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .sort((a, b) => b.balancePaisa - a.balancePaisa)
      .slice(0, 20);

    const paymentMethods = summarizePaymentMethods(paymentsGrouped).map(
      (pm) => ({
        method: pm.method,
        totalInPaisa: pm.inPaisa,
        totalOutPaisa: pm.outPaisa,
        count: pm.count,
      })
    );

    return {
      preset,
      salesTotalPaisa: totalSalesPaisa,
      salesCount: sales.length,
      salesCollectedPaisa: totalCollectedPaisa,
      salesDuePaisa: totalDuePaisa,
      cogsPaisa: totalCogsPaisa,
      grossProfitPaisa,
      grossMarginPercent,
      expensesTotalPaisa: totalExpensesPaisa,
      netProfitPaisa,
      netMarginPercent,
      purchasesTotalPaisa,
      purchasesPaidPaisa,
      purchasesDuePaisa,
      purchasesCount: purchasesAgg._count._all,
      chartSeries,
      bestSellingProducts,
      lowStockProducts,
      expenseCategories,
      customerDues,
      supplierPayables,
      paymentMethods,
    };
  },

  async getPeriodMetrics(
    shopId: string,
    options: {
      readonly preset?: ExtendedDatePreset;
      readonly startDate?: string | null;
      readonly endDate?: string | null;
    } = {}
  ) {
    const { start, end } = resolveDateRange({
      preset: options.preset ?? 'today',
      startDate: options.startDate,
      endDate: options.endDate,
    });
    return computePeriodFinancials(shopId, start, end);
  },

  async comparePeriods(
    shopId: string,
    periodA: {
      readonly startDate: string;
      readonly endDate: string;
    },
    periodB: {
      readonly startDate: string;
      readonly endDate: string;
    }
  ) {
    const [a, b] = await Promise.all([
      reportsService.getPeriodMetrics(shopId, periodA),
      reportsService.getPeriodMetrics(shopId, periodB),
    ]);

    const pctChange = (current: number, baseline: number): number | null => {
      if (baseline === 0) return current === 0 ? 0 : null;
      return Number((((current - baseline) / Math.abs(baseline)) * 100).toFixed(2));
    };

    return {
      periodA: a,
      periodB: b,
      delta: {
        salesDeltaPaisa: b.totalSalesPaisa - a.totalSalesPaisa,
        salesChangePercent: pctChange(b.totalSalesPaisa, a.totalSalesPaisa),
        netProfitDeltaPaisa: b.netProfitPaisa - a.netProfitPaisa,
        netProfitChangePercent: pctChange(b.netProfitPaisa, a.netProfitPaisa),
        expensesDeltaPaisa: b.totalExpensesPaisa - a.totalExpensesPaisa,
        expensesChangePercent: pctChange(
          b.totalExpensesPaisa,
          a.totalExpensesPaisa
        ),
        salesCountDelta: b.salesCount - a.salesCount,
      },
    };
  },

  async getProfitLoss(shopId: string, query: ProfitLossQueryInput) {
    const { start, end } = resolveDateRange({
      preset: 'month',
      startDate: query.startDate,
      endDate: query.endDate,
    });
    const financials = await computePeriodFinancials(shopId, start, end);

    return {
      range: financials.range,
      totalSalesPaisa: financials.totalSalesPaisa,
      totalCollectedPaisa: financials.totalCollectedPaisa,
      totalDuePaisa: financials.totalDuePaisa,
      totalPurchasesPaisa: financials.totalPurchasesPaisa,
      totalCogsPaisa: financials.totalCogsPaisa,
      grossProfitPaisa: financials.grossProfitPaisa,
      totalExpensesPaisa: financials.totalExpensesPaisa,
      netProfitPaisa: financials.netProfitPaisa,
      profitMarginPercent: financials.profitMarginPercent,
      expenseByCategory: financials.expenseByCategory.map((c) => ({
        categoryId: c.categoryId,
        categoryName: c.categoryName,
        amountPaisa: c.amountPaisa,
      })),
      topSellingProducts: financials.topSellingProducts.map((p) => ({
        productId: p.productId,
        productName: p.productName,
        quantitySold: p.quantitySold,
        revenuePaisa: p.revenuePaisa,
        grossProfitPaisa: p.grossProfitPaisa,
      })),
      paymentMethodBreakdown: financials.paymentMethodBreakdown,
    };
  },
};
