import type { PaymentMethod, UserRole } from '@prisma/client';
import { addDays, format } from 'date-fns';
import { z } from 'zod';

import { hasPermission } from '../../common/constants/permissions';
import { AppError } from '../../common/errors/AppError';
import {
  type ExtendedDatePreset,
  resolveDateRange,
} from '../../common/utils/dateRange.utils';
import { prisma } from '../../config/prisma';
import { cashbookService } from '../cashbook/cashbook.service';
import { expensesService } from '../expenses/expenses.service';
import { inventoryService } from '../inventory/inventory.service';
import { partiesService } from '../parties/parties.service';
import { reportsService } from '../reports/reports.service';
import {
  buildPendingProposal,
  formatDhakaDate,
  formatPaisa,
  formatQty,
  METHOD_LABELS,
  requireIntentPermission,
  scoreNameMatch,
  type ShopVoicePreloadedData,
  type VoiceInterpretResult,
} from './voice.helpers';
import type { VoiceIntentKind } from './voice.schema';

export interface GeminiFunctionDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export const VOICE_TOOL_DECLARATIONS: readonly GeminiFunctionDeclaration[] = [
  {
    name: 'get_sales_and_profit_report',
    description:
      'Get shop sales, collections, customer dues created, purchases, COGS, gross profit, net profit, expenses, returns, and payment method breakdown for a date preset or custom date range (startDate..endDate).',
    parameters: {
      type: 'OBJECT',
      properties: {
        preset: {
          type: 'STRING',
          enum: ['today', 'week', 'month', 'year', 'all'],
          description: 'Relative period preset if custom startDate/endDate are not provided.',
        },
        startDate: {
          type: 'STRING',
          description: 'Inclusive start date in YYYY-MM-DD (Asia/Dhaka).',
        },
        endDate: {
          type: 'STRING',
          description: 'Inclusive end date in YYYY-MM-DD (Asia/Dhaka).',
        },
      },
    },
  },
  {
    name: 'get_product_sales_ranking',
    description:
      'Rank products by best-selling (order="top") OR least-selling / slow-moving / zero-sales (order="bottom") within any date preset or custom startDate..endDate range.',
    parameters: {
      type: 'OBJECT',
      properties: {
        order: {
          type: 'STRING',
          enum: ['top', 'bottom'],
          description: 'Use "top" for most sold/best selling, "bottom" for least sold/worst selling.',
        },
        sortBy: {
          type: 'STRING',
          enum: ['quantity', 'revenue', 'profit'],
          description: 'Sort metric (default "quantity").',
        },
        limit: {
          type: 'INTEGER',
          description: 'Number of products to return (1-20, default 5).',
        },
        preset: {
          type: 'STRING',
          enum: ['today', 'week', 'month', 'year', 'all'],
        },
        startDate: {
          type: 'STRING',
          description: 'Inclusive start date YYYY-MM-DD.',
        },
        endDate: {
          type: 'STRING',
          description: 'Inclusive end date YYYY-MM-DD.',
        },
        includeZeroSales: {
          type: 'BOOLEAN',
          description: 'When order="bottom", include active products with 0 sales in range.',
        },
      },
      required: ['order'],
    },
  },
  {
    name: 'compare_periods',
    description:
      'Compare shop sales, net profit, expenses, and invoice count between two custom date ranges (Period A vs Period B), e.g., last month vs this month or yesterday vs today.',
    parameters: {
      type: 'OBJECT',
      properties: {
        labelA: { type: 'STRING' },
        startDateA: { type: 'STRING', description: 'Baseline start YYYY-MM-DD.' },
        endDateA: { type: 'STRING', description: 'Baseline end YYYY-MM-DD.' },
        labelB: { type: 'STRING' },
        startDateB: { type: 'STRING', description: 'Comparison start YYYY-MM-DD.' },
        endDateB: { type: 'STRING', description: 'Comparison end YYYY-MM-DD.' },
      },
      required: ['startDateA', 'endDateA', 'startDateB', 'endDateB'],
    },
  },
  {
    name: 'get_expense_summary',
    description:
      'Get total expenses, category-wise breakdown, and recent expense items for a preset or custom date range (startDate..endDate).',
    parameters: {
      type: 'OBJECT',
      properties: {
        preset: {
          type: 'STRING',
          enum: ['today', 'week', 'month', 'year', 'all'],
        },
        startDate: { type: 'STRING', description: 'YYYY-MM-DD.' },
        endDate: { type: 'STRING', description: 'YYYY-MM-DD.' },
        categoryQuery: {
          type: 'STRING',
          description: 'Optional expense category or title filter.',
        },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'get_inventory_and_products',
    description:
      'Inspect stock valuation, low-stock items, out-of-stock items, expiring products, or look up specific product prices, stock, SKU, category, brand, and expiry.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mode: {
          type: 'STRING',
          enum: ['valuation', 'low_stock', 'out_of_stock', 'expiring_soon', 'search'],
        },
        query: {
          type: 'STRING',
          description: 'Product name, SKU, barcode, category, or brand filter.',
        },
        expiryDays: {
          type: 'INTEGER',
          description: 'Days window for expiring_soon (default 45).',
        },
        limit: { type: 'INTEGER' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'get_customer_accounts',
    description:
      'Get customer dues/receivables, top purchasing customers, or lookup a specific customer balance and recent payment/ledger history.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Customer name or phone.' },
        dueOnly: { type: 'BOOLEAN' },
        sortBy: { type: 'STRING', enum: ['due', 'purchase'] },
        includeHistory: {
          type: 'BOOLEAN',
          description: 'Fetch recent payments & khata entries for a matched customer.',
        },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'get_supplier_accounts',
    description:
      'Get supplier payables, top suppliers, or lookup a specific supplier balance and recent payment/ledger history.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Supplier company/person name or phone.' },
        payableOnly: { type: 'BOOLEAN' },
        sortBy: { type: 'STRING', enum: ['payable', 'purchase'] },
        includeHistory: { type: 'BOOLEAN' },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'get_cashbook_and_balances',
    description:
      'Get live cashbook balances across Cash, bKash, Nagad, Rocket, Bank, and Card accounts, plus cash-in and cash-out totals for a period or date range.',
    parameters: {
      type: 'OBJECT',
      properties: {
        preset: {
          type: 'STRING',
          enum: ['today', 'week', 'month', 'year', 'all'],
        },
        startDate: { type: 'STRING' },
        endDate: { type: 'STRING' },
        method: {
          type: 'STRING',
          enum: ['all', 'cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'],
        },
        typeFilter: { type: 'STRING', enum: ['all', 'in', 'out'] },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'search_recent_transactions',
    description:
      'Search recent sales or purchase invoices by date range, payment status (paid/partial/due), document status (completed/returned/partial_return/void), or customer/supplier name.',
    parameters: {
      type: 'OBJECT',
      properties: {
        kind: { type: 'STRING', enum: ['sales', 'purchases'] },
        preset: {
          type: 'STRING',
          enum: ['today', 'week', 'month', 'year', 'all'],
        },
        startDate: { type: 'STRING' },
        endDate: { type: 'STRING' },
        paymentStatus: { type: 'STRING', enum: ['paid', 'partial', 'due'] },
        status: {
          type: 'STRING',
          enum: ['completed', 'returned', 'partial_return', 'void'],
        },
        partyQuery: { type: 'STRING' },
        limit: { type: 'INTEGER' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'propose_shop_action',
    description:
      'Prepare a write-action confirmation preview (expense entry, due collection, customer due, or supplier payment). NEVER executes immediately; always asks user confirmation first.',
    parameters: {
      type: 'OBJECT',
      properties: {
        kind: {
          type: 'STRING',
          enum: ['create_expense', 'collect_due', 'add_customer_due', 'pay_supplier'],
        },
        amountTaka: {
          type: 'NUMBER',
          description: 'Positive amount in BDT Taka (e.g. 250).',
        },
        paymentMethod: {
          type: 'STRING',
          enum: ['cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'],
        },
        partyQuery: {
          type: 'STRING',
          description: 'Customer or supplier name when kind != create_expense.',
        },
        title: { type: 'STRING', description: 'Expense title if create_expense.' },
        categoryHint: { type: 'STRING', description: 'Expense category hint.' },
        transcript: {
          type: 'STRING',
          description: 'If audio was provided, exact transcription of user speech.',
        },
      },
      required: ['kind', 'amountTaka'],
    },
  },
];

const presetSchema = z.enum(['today', 'week', 'month', 'year', 'all']);
const dateStrSchema = z.string().trim().min(4).max(40).optional();
const limitSchema = z.coerce.number().int().min(1).max(25).default(5);

const toolArgSchemas = {
  get_sales_and_profit_report: z.object({
    preset: presetSchema.optional(),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
  }),
  get_product_sales_ranking: z.object({
    order: z.enum(['top', 'bottom']).default('top'),
    sortBy: z.enum(['quantity', 'revenue', 'profit']).default('quantity'),
    limit: limitSchema,
    preset: presetSchema.optional(),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
    includeZeroSales: z.boolean().optional(),
  }),
  compare_periods: z.object({
    labelA: z.string().trim().max(80).optional(),
    startDateA: z.string().trim().min(4).max(40),
    endDateA: z.string().trim().min(4).max(40),
    labelB: z.string().trim().max(80).optional(),
    startDateB: z.string().trim().min(4).max(40),
    endDateB: z.string().trim().min(4).max(40),
  }),
  get_expense_summary: z.object({
    preset: presetSchema.optional(),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
    categoryQuery: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  }),
  get_inventory_and_products: z.object({
    mode: z
      .enum(['valuation', 'low_stock', 'out_of_stock', 'expiring_soon', 'search'])
      .default('search'),
    query: z.string().trim().max(160).optional(),
    expiryDays: z.coerce.number().int().min(1).max(365).default(45),
    limit: z.coerce.number().int().min(1).max(25).default(10),
  }),
  get_customer_accounts: z.object({
    query: z.string().trim().max(160).optional(),
    dueOnly: z.boolean().optional().default(false),
    sortBy: z.enum(['due', 'purchase']).default('due'),
    includeHistory: z.boolean().optional().default(false),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  }),
  get_supplier_accounts: z.object({
    query: z.string().trim().max(160).optional(),
    payableOnly: z.boolean().optional().default(false),
    sortBy: z.enum(['payable', 'purchase']).default('payable'),
    includeHistory: z.boolean().optional().default(false),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  }),
  get_cashbook_and_balances: z.object({
    preset: presetSchema.optional(),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
    method: z
      .enum(['all', 'cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'])
      .default('all'),
    typeFilter: z.enum(['all', 'in', 'out']).default('all'),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  }),
  search_recent_transactions: z.object({
    kind: z.enum(['sales', 'purchases']).default('sales'),
    preset: presetSchema.optional(),
    startDate: dateStrSchema,
    endDate: dateStrSchema,
    paymentStatus: z.enum(['paid', 'partial', 'due']).optional(),
    status: z.enum(['completed', 'returned', 'partial_return', 'void']).optional(),
    partyQuery: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(20).default(8),
  }),
  propose_shop_action: z.object({
    kind: z.enum([
      'create_expense',
      'collect_due',
      'add_customer_due',
      'pay_supplier',
    ]),
    amountTaka: z.coerce.number().finite().positive().max(20_000_000),
    paymentMethod: z
      .enum(['cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'])
      .default('cash'),
    partyQuery: z.string().trim().max(160).optional(),
    title: z.string().trim().max(180).optional(),
    categoryHint: z.string().trim().max(120).optional(),
    transcript: z.string().trim().max(500).optional(),
  }),
};

export interface ToolExecutionOutcome {
  readonly intentHint: VoiceIntentKind;
  readonly result: Record<string, unknown>;
  readonly terminalResult?: VoiceInterpretResult;
}

export type VoiceToolExecutor = (
  name: string,
  rawArgs: unknown,
  recognizedTextHint: string
) => Promise<ToolExecutionOutcome>;

export function inferVoiceIntentFromTools(
  intents: readonly VoiceIntentKind[]
): VoiceIntentKind {
  const unique = Array.from(new Set(intents));
  if (unique.length === 0) return 'unknown';
  if (unique.length === 1) return unique[0]!;
  return 'general_analytics';
}

export function createVoiceToolExecutor(params: {
  readonly shopId: string;
  readonly actorRole: UserRole;
  readonly locale: 'bn' | 'en';
  readonly shopData: ShopVoicePreloadedData;
}): VoiceToolExecutor {
  const { shopId, actorRole, locale, shopData } = params;
  const isBn = locale === 'bn';

  return async (name, rawArgs, recognizedTextHint) => {
    const argsObj = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

    switch (name) {
      case 'get_sales_and_profit_report': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        const parsed = toolArgSchemas.get_sales_and_profit_report.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'period_report',
            result: { error: 'Invalid date range parameters' },
          };
        }

        const metrics = await reportsService.getPeriodMetrics(shopId, {
          preset: parsed.data.preset as ExtendedDatePreset | undefined,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
        });
        const cash = await cashbookService.getSummaryByRange(shopId, {
          preset: parsed.data.preset as ExtendedDatePreset | undefined,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          limit: 1,
        });

        const isToday =
          !parsed.data.startDate &&
          !parsed.data.endDate &&
          (!parsed.data.preset || parsed.data.preset === 'today');

        return {
          intentHint: isToday ? 'today_summary' : 'period_report',
          result: {
            range: {
              startDate: formatDhakaDate(metrics.range.startDate, locale),
              endDate: formatDhakaDate(metrics.range.endDate, locale),
            },
            salesCount: metrics.salesCount,
            returnCount: metrics.returnCount,
            totalSalesTaka: formatPaisa(metrics.totalSalesPaisa, locale),
            totalCollectedTaka: formatPaisa(metrics.totalCollectedPaisa, locale),
            totalDueCreatedTaka: formatPaisa(metrics.totalDuePaisa, locale),
            totalPurchasesTaka: formatPaisa(metrics.totalPurchasesPaisa, locale),
            purchasesCount: metrics.purchasesCount,
            cogsTaka: formatPaisa(metrics.totalCogsPaisa, locale),
            grossProfitTaka: formatPaisa(metrics.grossProfitPaisa, locale),
            totalExpensesTaka: formatPaisa(metrics.totalExpensesPaisa, locale),
            expenseCount: metrics.expenseCount,
            netProfitTaka: formatPaisa(metrics.netProfitPaisa, locale),
            profitMarginPercent: metrics.profitMarginPercent,
            currentTotalCashBalanceTaka: formatPaisa(cash.totalCashPaisa, locale),
            expenseByCategory: metrics.expenseByCategory.slice(0, 5).map((c) => ({
              categoryName: c.categoryName,
              amountTaka: formatPaisa(c.amountPaisa, locale),
              count: c.count,
            })),
            paymentMethods: metrics.paymentMethodBreakdown.map((pm) => ({
              method: METHOD_LABELS[pm.method][locale],
              inTaka: formatPaisa(pm.inPaisa, locale),
              outTaka: formatPaisa(pm.outPaisa, locale),
            })),
          },
        };
      }

      case 'get_product_sales_ranking': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        const parsed = toolArgSchemas.get_product_sales_ranking.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'top_selling_products',
            result: { error: 'Invalid product ranking parameters' },
          };
        }

        const ranking = await reportsService.getProductSalesRanking(shopId, {
          order: parsed.data.order,
          sortBy: parsed.data.sortBy,
          limit: parsed.data.limit,
          preset: parsed.data.preset as ExtendedDatePreset | undefined,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          includeZeroSales: parsed.data.includeZeroSales,
        });

        const mapRow = (row: (typeof ranking.items)[number]) => ({
          productName: row.productName,
          soldQty: formatQty(row.soldBaseQty, row.baseUnit, locale),
          revenueTaka: formatPaisa(row.revenuePaisa, locale),
          profitTaka: formatPaisa(row.profitPaisa, locale),
        });

        return {
          intentHint:
            ranking.order === 'bottom'
              ? 'least_selling_products'
              : 'top_selling_products',
          result: {
            order: ranking.order,
            sortBy: ranking.sortBy,
            range: {
              startDate: formatDhakaDate(ranking.range.startDate, locale),
              endDate: formatDhakaDate(ranking.range.endDate, locale),
            },
            totalActiveProducts: ranking.totalActiveProducts,
            soldProductCount: ranking.soldProductCount,
            unsoldProductCount: ranking.unsoldProductCount,
            rankedProducts: ranking.items.map(mapRow),
            lowestSoldWithAtLeastOneSale: ranking.lowestSoldNonZero.map(mapRow),
            unsoldSampleNames: ranking.unsoldSample.map((u) => u.productName),
          },
        };
      }

      case 'compare_periods': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        const parsed = toolArgSchemas.compare_periods.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'period_comparison',
            result: { error: 'Invalid comparison date ranges' },
          };
        }

        const cmp = await reportsService.comparePeriods(
          shopId,
          { startDate: parsed.data.startDateA, endDate: parsed.data.endDateA },
          { startDate: parsed.data.startDateB, endDate: parsed.data.endDateB }
        );

        return {
          intentHint: 'period_comparison',
          result: {
            periodA: {
              label:
                parsed.data.labelA ||
                `${formatDhakaDate(cmp.periodA.range.startDate, locale)} - ${formatDhakaDate(cmp.periodA.range.endDate, locale)}`,
              salesCount: cmp.periodA.salesCount,
              totalSalesTaka: formatPaisa(cmp.periodA.totalSalesPaisa, locale),
              netProfitTaka: formatPaisa(cmp.periodA.netProfitPaisa, locale),
              totalExpensesTaka: formatPaisa(
                cmp.periodA.totalExpensesPaisa,
                locale
              ),
              totalPurchasesTaka: formatPaisa(
                cmp.periodA.totalPurchasesPaisa,
                locale
              ),
            },
            periodB: {
              label:
                parsed.data.labelB ||
                `${formatDhakaDate(cmp.periodB.range.startDate, locale)} - ${formatDhakaDate(cmp.periodB.range.endDate, locale)}`,
              salesCount: cmp.periodB.salesCount,
              totalSalesTaka: formatPaisa(cmp.periodB.totalSalesPaisa, locale),
              netProfitTaka: formatPaisa(cmp.periodB.netProfitPaisa, locale),
              totalExpensesTaka: formatPaisa(
                cmp.periodB.totalExpensesPaisa,
                locale
              ),
              totalPurchasesTaka: formatPaisa(
                cmp.periodB.totalPurchasesPaisa,
                locale
              ),
            },
            changes: {
              salesDeltaTaka: formatPaisa(cmp.delta.salesDeltaPaisa, locale),
              salesChangePercent: cmp.delta.salesChangePercent,
              netProfitDeltaTaka: formatPaisa(
                cmp.delta.netProfitDeltaPaisa,
                locale
              ),
              netProfitChangePercent: cmp.delta.netProfitChangePercent,
              expensesDeltaTaka: formatPaisa(
                cmp.delta.expensesDeltaPaisa,
                locale
              ),
              expensesChangePercent: cmp.delta.expensesChangePercent,
            },
          },
        };
      }

      case 'get_expense_summary': {
        requireIntentPermission(actorRole, 'expenses.manage', locale);
        const parsed = toolArgSchemas.get_expense_summary.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'expense_summary',
            result: { error: 'Invalid expense filter parameters' },
          };
        }

        const summary = await expensesService.getSummaryByRange(shopId, {
          preset: parsed.data.preset as ExtendedDatePreset | undefined,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          categoryQuery: parsed.data.categoryQuery,
          limit: parsed.data.limit,
        });

        return {
          intentHint: 'expense_summary',
          result: {
            range: {
              startDate: formatDhakaDate(summary.range.startDate, locale),
              endDate: formatDhakaDate(summary.range.endDate, locale),
            },
            expenseCount: summary.expenseCount,
            totalExpenseTaka: formatPaisa(summary.totalAmountPaisa, locale),
            categories: summary.categories.map((c) => ({
              categoryName: c.categoryName,
              totalTaka: formatPaisa(c.totalAmountPaisa, locale),
              expenseCount: c.expenseCount,
            })),
            recentExpenses: summary.recentExpenses.map((e) => ({
              title: e.title,
              categoryName: e.categoryName,
              amountTaka: formatPaisa(e.amountPaisa, locale),
              paymentMethod: METHOD_LABELS[e.paymentMethod][locale],
              date: formatDhakaDate(e.spentAt, locale),
            })),
          },
        };
      }

      case 'get_inventory_and_products': {
        if (
          !hasPermission(actorRole, 'products.manage') &&
          !hasPermission(actorRole, 'sales.create')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'পণ্য বা স্টক তথ্য দেখার অনুমতি নেই'
              : 'Not permitted to inspect stock or products'
          );
        }
        const parsed = toolArgSchemas.get_inventory_and_products.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'product_check',
            result: { error: 'Invalid inventory parameters' },
          };
        }

        const overview = await inventoryService.getSummary(shopId);
        const { mode, query, expiryDays, limit } = parsed.data;
        const soonCutoffKey = format(
          addDays(new Date(), expiryDays),
          'yyyy-MM-dd'
        );

        let filtered = overview.items;
        let intentHint: VoiceIntentKind = 'product_check';

        if (mode === 'low_stock') {
          intentHint = 'low_stock';
          filtered = overview.items
            .filter((i) => i.currentStock <= i.minStock)
            .sort((a, b) => a.currentStock - b.currentStock);
        } else if (mode === 'out_of_stock') {
          intentHint = 'low_stock';
          filtered = overview.items.filter((i) => i.currentStock <= 0);
        } else if (mode === 'expiring_soon') {
          intentHint = 'expiry_alert';
          filtered = overview.items
            .filter(
              (i) =>
                i.trackExpiry &&
                i.nearestExpiryDate !== null &&
                i.nearestExpiryDate.slice(0, 10) <= soonCutoffKey
            )
            .sort((a, b) =>
              (a.nearestExpiryDate ?? '').localeCompare(b.nearestExpiryDate ?? '')
            );
          if (filtered.length === 0) {
            filtered = overview.items
              .filter((i) => i.trackExpiry && i.nearestExpiryDate !== null)
              .sort((a, b) =>
                (a.nearestExpiryDate ?? '').localeCompare(
                  b.nearestExpiryDate ?? ''
                )
              );
          }
        } else if (query && query.length >= 2) {
          intentHint = 'product_check';
          filtered = overview.items
            .map((item) => ({
              item,
              score: Math.max(
                scoreNameMatch(query, item.name),
                scoreNameMatch(query, item.sku),
                scoreNameMatch(query, item.barcode ?? ''),
                scoreNameMatch(query, item.categoryName),
                scoreNameMatch(query, item.brandName ?? '')
              ),
            }))
            .filter((x) => x.score >= 40)
            .sort((a, b) => b.score - a.score)
            .map((x) => x.item);
        }

        return {
          intentHint,
          result: {
            mode,
            valuation: {
              totalProducts: overview.valuation.totalProducts,
              totalUnits: overview.valuation.totalUnits,
              lowStockCount: overview.valuation.lowStockCount,
              outOfStockCount: overview.valuation.outOfStockCount,
              expiringWithin45DaysCount: overview.valuation.expiringSoonCount,
              totalCostValueTaka: formatPaisa(
                overview.valuation.totalCostValuePaisa,
                locale
              ),
              totalSellingValueTaka: formatPaisa(
                overview.valuation.totalSellingValuePaisa,
                locale
              ),
              potentialProfitTaka: formatPaisa(
                overview.valuation.potentialProfitPaisa,
                locale
              ),
            },
            matchedCount: filtered.length,
            items: filtered.slice(0, limit).map((i) => ({
              name: i.name,
              sku: i.sku,
              categoryName: i.categoryName,
              brandName: i.brandName,
              currentStock: formatQty(i.currentStock, i.baseUnit, locale),
              minStock: formatQty(i.minStock, i.baseUnit, locale),
              purchasePriceTaka: formatPaisa(i.purchasePricePaisa, locale),
              sellingPriceTaka: formatPaisa(i.sellingPricePaisa, locale),
              nearestExpiryDate: i.nearestExpiryDate
                ? formatDhakaDate(i.nearestExpiryDate, locale)
                : null,
              nearestBatchNumber: i.nearestBatchNumber,
            })),
          },
        };
      }

      case 'get_customer_accounts': {
        requireIntentPermission(actorRole, 'parties.manage', locale);
        const parsed = toolArgSchemas.get_customer_accounts.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'customer_due',
            result: { error: 'Invalid customer query parameters' },
          };
        }

        const { query, dueOnly, sortBy, includeHistory, limit } = parsed.data;
        const pool = query
          ? (
              await partiesService.listCustomers(shopId, 1, 20, query, dueOnly)
            ).items
          : shopData.customers;

        const baseFiltered = dueOnly
          ? pool.filter((c) => c.currentDuePaisa > 0)
          : pool;

        const ranked = query
          ? baseFiltered
              .map((c) => ({
                c,
                score: Math.max(
                  scoreNameMatch(query, c.name),
                  scoreNameMatch(query, c.phone)
                ),
              }))
              .sort((a, b) => b.score - a.score)
              .map((x) => x.c)
          : [...baseFiltered].sort((a, b) =>
              sortBy === 'purchase'
                ? b.totalPurchasePaisa - a.totalPurchasePaisa
                : b.currentDuePaisa - a.currentDuePaisa
            );

        let matchedCustomerHistory: Record<string, unknown> | null = null;
        if (includeHistory && ranked[0]) {
          const ledger = await partiesService.getCustomerLedger(
            shopId,
            ranked[0].id
          );
          matchedCustomerHistory = {
            customerName: ledger.customer.name,
            currentDueTaka: formatPaisa(ledger.currentDuePaisa, locale),
            recentPayments: ledger.paymentHistory.slice(0, 5).map((p) => ({
              amountTaka: formatPaisa(p.amountPaisa, locale),
              method: METHOD_LABELS[p.method][locale],
              date: formatDhakaDate(p.paidAt, locale),
              note: p.note,
            })),
            recentEntries: ledger.entries.slice(0, 5).map((e) => ({
              entryType: e.entryType,
              invoiceNo: e.invoiceNo,
              debitTaka: formatPaisa(e.debitPaisa, locale),
              creditTaka: formatPaisa(e.creditPaisa, locale),
              date: formatDhakaDate(e.entryDate, locale),
            })),
          };
        }

        const totalReceivablePaisa = shopData.customers.reduce(
          (sum, c) => sum + Math.max(0, c.currentDuePaisa),
          0
        );
        const dueCount = shopData.customers.filter(
          (c) => c.currentDuePaisa > 0
        ).length;

        return {
          intentHint: 'customer_due',
          result: {
            totalCustomersCount: shopData.customers.length,
            dueCustomersCount: dueCount,
            totalReceivableTaka: formatPaisa(totalReceivablePaisa, locale),
            customers: ranked.slice(0, limit).map((c) => ({
              name: c.name,
              phone: c.phone,
              currentDueTaka: formatPaisa(c.currentDuePaisa, locale),
              totalPurchaseTaka: formatPaisa(c.totalPurchasePaisa, locale),
              saleCount: c.saleCount ?? null,
            })),
            matchedCustomerHistory,
          },
        };
      }

      case 'get_supplier_accounts': {
        requireIntentPermission(actorRole, 'parties.manage', locale);
        const parsed = toolArgSchemas.get_supplier_accounts.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'supplier_payable',
            result: { error: 'Invalid supplier query parameters' },
          };
        }

        const { query, payableOnly, sortBy, includeHistory, limit } = parsed.data;
        const pool = query
          ? (
              await partiesService.listSuppliers(
                shopId,
                1,
                20,
                query,
                payableOnly
              )
            ).items
          : shopData.suppliers;

        const baseFiltered = payableOnly
          ? pool.filter((s) => s.currentPayablePaisa > 0)
          : pool;

        const ranked = query
          ? baseFiltered
              .map((s) => ({
                s,
                score: Math.max(
                  scoreNameMatch(query, s.companyName),
                  scoreNameMatch(query, s.name),
                  scoreNameMatch(query, s.phone)
                ),
              }))
              .sort((a, b) => b.score - a.score)
              .map((x) => x.s)
          : [...baseFiltered].sort((a, b) =>
              sortBy === 'purchase'
                ? (b.totalPurchasePaisa ?? 0) - (a.totalPurchasePaisa ?? 0)
                : b.currentPayablePaisa - a.currentPayablePaisa
            );

        let matchedSupplierHistory: Record<string, unknown> | null = null;
        if (includeHistory && ranked[0]) {
          const ledger = await partiesService.getSupplierLedger(
            shopId,
            ranked[0].id
          );
          matchedSupplierHistory = {
            companyName: ledger.supplier.companyName,
            contactName: ledger.supplier.name,
            currentPayableTaka: formatPaisa(ledger.currentPayablePaisa, locale),
            recentPayments: ledger.paymentHistory.slice(0, 5).map((p) => ({
              amountTaka: formatPaisa(p.amountPaisa, locale),
              method: METHOD_LABELS[p.method][locale],
              date: formatDhakaDate(p.paidAt, locale),
              note: p.note,
            })),
          };
        }

        const totalPayablePaisa = shopData.suppliers.reduce(
          (sum, s) => sum + Math.max(0, s.currentPayablePaisa),
          0
        );
        const payableCount = shopData.suppliers.filter(
          (s) => s.currentPayablePaisa > 0
        ).length;

        return {
          intentHint: 'supplier_payable',
          result: {
            totalSuppliersCount: shopData.suppliers.length,
            payableSuppliersCount: payableCount,
            totalPayableTaka: formatPaisa(totalPayablePaisa, locale),
            suppliers: ranked.slice(0, limit).map((s) => ({
              companyName: s.companyName,
              contactName: s.name,
              phone: s.phone,
              currentPayableTaka: formatPaisa(s.currentPayablePaisa, locale),
              totalPurchaseTaka:
                typeof s.totalPurchasePaisa === 'number'
                  ? formatPaisa(s.totalPurchasePaisa, locale)
                  : null,
            })),
            matchedSupplierHistory,
          },
        };
      }

      case 'get_cashbook_and_balances': {
        if (
          !hasPermission(actorRole, 'cashbook.manage') &&
          !hasPermission(actorRole, 'reports.view')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'ক্যাশবুক ও ব্যালেন্স দেখার অনুমতি নেই'
              : 'Not permitted to view cashbook balances'
          );
        }
        const parsed = toolArgSchemas.get_cashbook_and_balances.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'cashbook_summary',
            result: { error: 'Invalid cashbook parameters' },
          };
        }

        const summary = await cashbookService.getSummaryByRange(shopId, {
          preset: parsed.data.preset as ExtendedDatePreset | undefined,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          method: parsed.data.method,
          typeFilter: parsed.data.typeFilter,
          limit: parsed.data.limit,
        });

        return {
          intentHint: 'cashbook_summary',
          result: {
            range: {
              startDate: formatDhakaDate(summary.range.startDate, locale),
              endDate: formatDhakaDate(summary.range.endDate, locale),
            },
            totalCashBalanceTaka: formatPaisa(summary.totalCashPaisa, locale),
            accounts: summary.accounts.map((acc) => ({
              methodCode: acc.method,
              methodLabel: METHOD_LABELS[acc.method][locale],
              balanceTaka: formatPaisa(acc.balancePaisa, locale),
            })),
            openingBalanceTaka: formatPaisa(summary.openingBalancePaisa, locale),
            cashInTaka: formatPaisa(summary.cashInPaisa, locale),
            cashOutTaka: formatPaisa(summary.cashOutPaisa, locale),
            closingBalanceTaka: formatPaisa(summary.closingBalancePaisa, locale),
            recentEntries: summary.items.map((entry) => ({
              entryType: entry.entryType,
              method: METHOD_LABELS[entry.paymentMethod][locale],
              amountTaka: formatPaisa(entry.amountPaisa, locale),
              category: entry.categoryLabel,
              date: formatDhakaDate(entry.entryAt, locale),
              note: entry.note,
            })),
          },
        };
      }

      case 'search_recent_transactions': {
        const parsed = toolArgSchemas.search_recent_transactions.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'recent_transactions',
            result: { error: 'Invalid transaction search parameters' },
          };
        }

        const { kind, preset, startDate, endDate, paymentStatus, status, partyQuery, limit } =
          parsed.data;

        if (kind === 'sales') {
          if (
            !hasPermission(actorRole, 'sales.create') &&
            !hasPermission(actorRole, 'reports.view')
          ) {
            throw AppError.forbidden(
              isBn
                ? 'বিক্রয় চালান দেখার অনুমতি নেই'
                : 'Not permitted to view sales invoices'
            );
          }

          const { start, end } = resolveDateRange({
            preset: (preset as ExtendedDatePreset | undefined) ?? 'month',
            startDate,
            endDate,
          });

          const sales = await prisma.sale.findMany({
            where: {
              shopId,
              deletedAt: null,
              soldAt: { gte: start, lte: end },
              ...(paymentStatus ? { paymentStatus } : {}),
              ...(status ? { status } : { status: { not: 'void' } }),
              ...(partyQuery
                ? {
                    OR: [
                      {
                        invoiceNo: {
                          contains: partyQuery,
                          mode: 'insensitive',
                        },
                      },
                      {
                        customer: {
                          name: { contains: partyQuery, mode: 'insensitive' },
                        },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: { soldAt: 'desc' },
            include: {
              customer: { select: { name: true } },
            },
          });

          const totalAmountPaisa = sales.reduce(
            (sum, s) => sum + s.grandTotalPaisa,
            0
          );
          const totalDuePaisa = sales.reduce(
            (sum, s) => sum + Math.max(0, s.grandTotalPaisa - s.paidPaisa),
            0
          );

          return {
            intentHint: 'recent_transactions',
            result: {
              kind: 'sales',
              range: {
                startDate: formatDhakaDate(start, locale),
                endDate: formatDhakaDate(end, locale),
              },
              totalCount: sales.length,
              totalAmountTaka: formatPaisa(totalAmountPaisa, locale),
              totalDueTaka: formatPaisa(totalDuePaisa, locale),
              invoices: sales.slice(0, limit).map((s) => ({
                invoiceNo: s.invoiceNo,
                customerName:
                  s.customer?.name ?? (isBn ? 'সাধারণ কাস্টমার' : 'Walk-in'),
                grandTotalTaka: formatPaisa(s.grandTotalPaisa, locale),
                paidTaka: formatPaisa(s.paidPaisa, locale),
                dueTaka: formatPaisa(
                  Math.max(0, s.grandTotalPaisa - s.paidPaisa),
                  locale
                ),
                paymentStatus: s.paymentStatus,
                status: s.status,
                date: formatDhakaDate(s.soldAt, locale),
              })),
            },
          };
        }

        requireIntentPermission(actorRole, 'purchases.manage', locale);
        const { start, end } = resolveDateRange({
          preset: (preset as ExtendedDatePreset | undefined) ?? 'month',
          startDate,
          endDate,
        });

        const purchases = await prisma.purchase.findMany({
          where: {
            shopId,
            deletedAt: null,
            purchasedAt: { gte: start, lte: end },
            ...(paymentStatus ? { paymentStatus } : {}),
            ...(status ? { status } : { status: { not: 'void' } }),
            ...(partyQuery
              ? {
                  OR: [
                    {
                      invoiceNo: {
                        contains: partyQuery,
                        mode: 'insensitive',
                      },
                    },
                    {
                      supplier: {
                        companyName: {
                          contains: partyQuery,
                          mode: 'insensitive',
                        },
                      },
                    },
                  ],
                }
              : {}),
          },
          orderBy: { purchasedAt: 'desc' },
          include: {
            supplier: { select: { companyName: true } },
          },
        });

        const totalAmountPaisa = purchases.reduce(
          (sum, p) => sum + p.grandTotalPaisa,
          0
        );
        const totalDuePaisa = purchases.reduce(
          (sum, p) => sum + Math.max(0, p.grandTotalPaisa - p.paidPaisa),
          0
        );

        return {
          intentHint: 'recent_transactions',
          result: {
            kind: 'purchases',
            range: {
              startDate: formatDhakaDate(start, locale),
              endDate: formatDhakaDate(end, locale),
            },
            totalCount: purchases.length,
            totalAmountTaka: formatPaisa(totalAmountPaisa, locale),
            totalPayableTaka: formatPaisa(totalDuePaisa, locale),
            invoices: purchases.slice(0, limit).map((p) => ({
              invoiceNo: p.invoiceNo,
              supplierName: p.supplier.companyName,
              grandTotalTaka: formatPaisa(p.grandTotalPaisa, locale),
              paidTaka: formatPaisa(p.paidPaisa, locale),
              payableTaka: formatPaisa(
                Math.max(0, p.grandTotalPaisa - p.paidPaisa),
                locale
              ),
              paymentStatus: p.paymentStatus,
              status: p.status,
              date: formatDhakaDate(p.purchasedAt, locale),
            })),
          },
        };
      }

      case 'propose_shop_action': {
        const parsed = toolArgSchemas.propose_shop_action.safeParse(argsObj);
        if (!parsed.success) {
          return {
            intentHint: 'unknown',
            result: {
              error: 'Missing valid kind or positive amountTaka for proposal',
            },
          };
        }

        const amountPaisa = Math.round(parsed.data.amountTaka * 100);
        const proposal = buildPendingProposal({
          kind: parsed.data.kind,
          actorRole,
          locale,
          amountPaisa,
          paymentMethod: parsed.data.paymentMethod as PaymentMethod,
          partyQuery: parsed.data.partyQuery ?? null,
          title: parsed.data.title ?? null,
          categoryHint: parsed.data.categoryHint ?? null,
          recognizedText:
            parsed.data.transcript?.trim() || recognizedTextHint,
          source: 'gemini',
          shopData,
        });

        return {
          intentHint: proposal.intent,
          result: { ok: true, pendingConfirmation: true },
          terminalResult: proposal,
        };
      }

      default:
        return {
          intentHint: 'unknown',
          result: { error: `Unknown tool: ${name}` },
        };
    }
  };
}
