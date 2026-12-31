import type { PaymentMethod } from '@prisma/client';
import {
  endOfDay,
  format,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
  subDays,
} from 'date-fns';
import { Decimal } from 'decimal.js';

import {
  calculateStockValuePaisa,
} from '../../common/utils/calculations/inventory.calculation';
import { calculateDueAmountPaisa } from '../../common/utils/calculations/payment.calculation';
import {
  calculateGrossProfitPaisa,
  calculateNetProfitPaisa,
  calculateProfitMarginPercent,
} from '../../common/utils/calculations/profit.calculation';
import { roundToPaisa } from '../../common/utils/calculations/sales.calculation';
import { prisma } from '../../config/prisma';
import type { DashboardPreset, ProfitLossQueryInput } from './reports.schema';

const ALL_PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'card',
  'other',
];

function getPresetRange(preset: DashboardPreset, now: Date): {
  readonly start: Date;
  readonly end: Date;
} {
  const end = endOfDay(now);
  switch (preset) {
    case 'today':
      return { start: startOfDay(now), end };
    case 'week':
      return { start: startOfWeek(now, { weekStartsOn: 6 }), end };
    case 'month':
      return { start: startOfMonth(now), end };
    case 'year':
      return { start: startOfYear(now), end };
  }
}

export const reportsService = {
  async getDashboardSummary(shopId: string, preset: DashboardPreset) {
    const now = new Date();
    const { start, end } = getPresetRange(preset, now);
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
          grandTotalPaisa: true,
          paidPaisa: true,
          items: {
            where: { deletedAt: null },
            select: {
              baseQuantity: true,
              costPricePaisa: true,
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
        select: { soldAt: true, grandTotalPaisa: true },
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
    ]);

    let periodSalesPaisa = 0;
    let periodCollectedPaisa = 0;
    let periodDueSalesPaisa = 0;
    let periodCogsPaisa = 0;

    for (const sale of periodSales) {
      periodSalesPaisa += sale.grandTotalPaisa;
      periodCollectedPaisa += Math.min(sale.paidPaisa, sale.grandTotalPaisa);
      periodDueSalesPaisa += calculateDueAmountPaisa(
        sale.grandTotalPaisa,
        sale.paidPaisa
      );
      for (const item of sale.items) {
        periodCogsPaisa += roundToPaisa(
          new Decimal(Math.max(0, item.costPricePaisa)).mul(
            Math.max(0, Number(item.baseQuantity))
          )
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
      const due =
        (row._sum.debitPaisa ?? 0) - (row._sum.creditPaisa ?? 0);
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
        });
      }
    }
    const lowStockProducts = lowStockProductsList
      .sort((a, b) => a.currentStock - b.currentStock)
      .slice(0, 8);

    const salesByDate = new Map<string, number>();
    for (const s of chartSales) {
      const key = format(s.soldAt, 'yyyy-MM-dd');
      salesByDate.set(key, (salesByDate.get(key) ?? 0) + s.grandTotalPaisa);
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
        occurredAt: e.spentAt,
      })),
    ]
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, 10);

    return {
      preset,
      range: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      periodSalesPaisa,
      periodCollectedPaisa,
      periodDueSalesPaisa,
      periodPurchasesPaisa,
      periodExpensesPaisa,
      periodCogsPaisa,
      periodGrossProfitPaisa,
      periodNetProfitPaisa,
      profitMarginPercent,
      salesCount: periodSales.length,
      purchasesCount: periodPurchasesAgg._count.id,
      expensesCount: periodExpensesAgg._count.id,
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
    };
  },

  async getProfitLoss(shopId: string, query: ProfitLossQueryInput) {
    const now = new Date();
    const start = query.startDate
      ? startOfDay(new Date(query.startDate))
      : startOfMonth(now);
    const end = query.endDate
      ? endOfDay(new Date(query.endDate))
      : endOfDay(now);

    const [sales, purchasesAgg, expenses, paymentsGrouped] = await Promise.all([
      prisma.sale.findMany({
        where: {
          shopId,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          soldAt: { gte: start, lte: end },
        },
        select: {
          grandTotalPaisa: true,
          paidPaisa: true,
          items: {
            where: { deletedAt: null },
            select: {
              productId: true,
              productName: true,
              baseQuantity: true,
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
      }),
    ]);

    let totalSalesPaisa = 0;
    let totalCollectedPaisa = 0;
    let totalDuePaisa = 0;
    let totalCogsPaisa = 0;

    const productPerformanceMap = new Map<
      string,
      {
        productId: string;
        productName: string;
        quantitySold: number;
        revenuePaisa: number;
        cogsPaisa: number;
      }
    >();

    for (const sale of sales) {
      totalSalesPaisa += sale.grandTotalPaisa;
      totalCollectedPaisa += Math.min(sale.paidPaisa, sale.grandTotalPaisa);
      totalDuePaisa += calculateDueAmountPaisa(
        sale.grandTotalPaisa,
        sale.paidPaisa
      );

      for (const item of sale.items) {
        const qty = Math.max(0, Number(item.baseQuantity));
        const itemCogs = roundToPaisa(
          new Decimal(Math.max(0, item.costPricePaisa)).mul(qty)
        );
        totalCogsPaisa += itemCogs;

        const existing = productPerformanceMap.get(item.productId);
        if (existing) {
          existing.quantitySold = new Decimal(existing.quantitySold)
            .plus(qty)
            .toDecimalPlaces(4)
            .toNumber();
          existing.revenuePaisa += item.netTotalPaisa;
          existing.cogsPaisa += itemCogs;
        } else {
          productPerformanceMap.set(item.productId, {
            productId: item.productId,
            productName: item.productName,
            quantitySold: qty,
            revenuePaisa: item.netTotalPaisa,
            cogsPaisa: itemCogs,
          });
        }
      }
    }

    const expenseByCatMap = new Map<
      string,
      { categoryId: string; categoryName: string; amountPaisa: number }
    >();
    let totalExpensesPaisa = 0;

    for (const exp of expenses) {
      totalExpensesPaisa += exp.amountPaisa;
      const existing = expenseByCatMap.get(exp.categoryId);
      if (existing) {
        existing.amountPaisa += exp.amountPaisa;
      } else {
        expenseByCatMap.set(exp.categoryId, {
          categoryId: exp.categoryId,
          categoryName: exp.category.name,
          amountPaisa: exp.amountPaisa,
        });
      }
    }

    const paymentMap = new Map<
      PaymentMethod,
      { method: PaymentMethod; inPaisa: number; outPaisa: number; netPaisa: number }
    >();
    for (const row of paymentsGrouped) {
      const entry = paymentMap.get(row.method) ?? {
        method: row.method,
        inPaisa: 0,
        outPaisa: 0,
        netPaisa: 0,
      };
      const amt = row._sum.amountPaisa ?? 0;
      if (row.direction === 'in') {
        entry.inPaisa += amt;
        entry.netPaisa += amt;
      } else {
        entry.outPaisa += amt;
        entry.netPaisa -= amt;
      }
      paymentMap.set(row.method, entry);
    }

    const grossProfitPaisa = calculateGrossProfitPaisa(
      totalSalesPaisa,
      totalCogsPaisa
    );
    const netProfitPaisa = calculateNetProfitPaisa(
      grossProfitPaisa,
      totalExpensesPaisa
    );

    const topSellingProducts = Array.from(productPerformanceMap.values())
      .map((item) => ({
        productId: item.productId,
        productName: item.productName,
        quantitySold: item.quantitySold,
        revenuePaisa: item.revenuePaisa,
        grossProfitPaisa: calculateGrossProfitPaisa(
          item.revenuePaisa,
          item.cogsPaisa
        ),
      }))
      .sort((a, b) => b.revenuePaisa - a.revenuePaisa)
      .slice(0, 15);

    return {
      range: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      totalSalesPaisa,
      totalCollectedPaisa,
      totalDuePaisa,
      totalPurchasesPaisa: purchasesAgg._sum.grandTotalPaisa ?? 0,
      totalCogsPaisa,
      grossProfitPaisa,
      totalExpensesPaisa,
      netProfitPaisa,
      profitMarginPercent: calculateProfitMarginPercent(
        netProfitPaisa,
        totalSalesPaisa
      ),
      expenseByCategory: Array.from(expenseByCatMap.values()).sort(
        (a, b) => b.amountPaisa - a.amountPaisa
      ),
      topSellingProducts,
      paymentMethodBreakdown: Array.from(paymentMap.values()),
    };
  },
};
