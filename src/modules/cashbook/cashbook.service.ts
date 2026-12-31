import type { PaymentMethod } from '@prisma/client';

import { recordAuditLog } from '../../common/utils/audit';
import {
  type ExtendedDatePreset,
  getPresetDateRange,
  resolveDateRange,
} from '../../common/utils/dateRange.utils';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CashbookQueryInput,
  CreateCashbookEntryInput,
} from './cashbook.schema';

const METHOD_LIST: readonly PaymentMethod[] = [
  'cash',
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'card',
  'other',
];

const METHOD_SEARCH_LABELS: Record<PaymentMethod, string> = {
  cash: 'নগদ cash',
  bkash: 'বিকাশ bkash',
  nagad: 'নগদ nagad',
  rocket: 'রকেট rocket',
  bank: 'ব্যাংক bank',
  card: 'কার্ড card',
  other: 'অন্যান্য other',
};

async function computeCashbookSummary(
  shopId: string,
  range: { readonly start: Date; readonly end: Date },
  options: {
    readonly typeFilter: 'all' | 'in' | 'out';
    readonly method: PaymentMethod | 'all';
    readonly search?: string;
    readonly page: number;
    readonly limit: number;
  }
) {
  const [groupedAll, groupedOpening, periodEntries] = await Promise.all([
    prisma.cashbookEntry.groupBy({
      by: ['paymentMethod', 'entryType'],
      where: { shopId, deletedAt: null },
      _sum: { amountPaisa: true },
    }),
    prisma.cashbookEntry.groupBy({
      by: ['entryType'],
      where: {
        shopId,
        deletedAt: null,
        entryAt: { lt: range.start },
      },
      _sum: { amountPaisa: true },
    }),
    prisma.cashbookEntry.findMany({
      where: {
        shopId,
        deletedAt: null,
        entryAt: { gte: range.start, lte: range.end },
      },
      orderBy: [{ entryAt: 'desc' }, { createdAt: 'desc' }],
    }),
  ]);

  const balancesByMethod: Record<PaymentMethod, number> = {
    cash: 0,
    bkash: 0,
    nagad: 0,
    rocket: 0,
    bank: 0,
    card: 0,
    other: 0,
  };
  for (const row of groupedAll) {
    const amount = row._sum.amountPaisa ?? 0;
    const signed = row.entryType === 'CASH_OUT' ? -amount : amount;
    balancesByMethod[row.paymentMethod] += signed;
  }

  const accounts = METHOD_LIST.map((code) => ({
    method: code,
    balancePaisa: balancesByMethod[code],
  }));

  const totalCashPaisa = accounts.reduce(
    (sum, acc) => sum + acc.balancePaisa,
    0
  );

  let openingBalancePaisa = 0;
  for (const row of groupedOpening) {
    const amount = row._sum.amountPaisa ?? 0;
    openingBalancePaisa += row.entryType === 'CASH_OUT' ? -amount : amount;
  }

  let cashInPaisa = 0;
  let cashOutPaisa = 0;
  for (const entry of periodEntries) {
    if (entry.entryType === 'CASH_OUT') {
      cashOutPaisa += entry.amountPaisa;
    } else {
      cashInPaisa += entry.amountPaisa;
    }
  }

  const netPeriodPaisa = cashInPaisa - cashOutPaisa;
  const closingBalancePaisa = openingBalancePaisa + netPeriodPaisa;

  const searchLower = options.search?.trim().toLowerCase() ?? '';
  const filtered = periodEntries.filter((entry) => {
    if (
      options.typeFilter === 'in' &&
      entry.entryType !== 'CASH_IN' &&
      entry.entryType !== 'OPENING'
    ) {
      return false;
    }
    if (options.typeFilter === 'out' && entry.entryType !== 'CASH_OUT') {
      return false;
    }
    if (options.method !== 'all' && entry.paymentMethod !== options.method) {
      return false;
    }
    if (!searchLower) return true;
    return (
      entry.categoryLabel.toLowerCase().includes(searchLower) ||
      (entry.note?.toLowerCase().includes(searchLower) ?? false) ||
      METHOD_SEARCH_LABELS[entry.paymentMethod].includes(searchLower)
    );
  });

  const startIdx = (options.page - 1) * options.limit;
  const paged = filtered.slice(startIdx, startIdx + options.limit);

  return {
    totalCashPaisa,
    balancesByMethod,
    accounts,
    openingBalancePaisa,
    cashInPaisa,
    cashOutPaisa,
    netPeriodPaisa,
    closingBalancePaisa,
    items: paged,
    meta: buildPaginationMeta(options.page, options.limit, filtered.length),
  };
}

export const cashbookService = {
  async getSummaryAndEntries(shopId: string, query: CashbookQueryInput) {
    const range = getPresetDateRange(query.preset);
    const result = await computeCashbookSummary(shopId, range, {
      typeFilter: query.typeFilter,
      method: query.method,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });
    return {
      preset: query.preset,
      ...result,
    };
  },

  async getSummaryByRange(
    shopId: string,
    options: {
      readonly preset?: ExtendedDatePreset;
      readonly startDate?: string | null;
      readonly endDate?: string | null;
      readonly method?: PaymentMethod | 'all';
      readonly typeFilter?: 'all' | 'in' | 'out';
      readonly limit?: number;
    } = {}
  ) {
    const range = resolveDateRange({
      preset: options.preset ?? 'today',
      startDate: options.startDate,
      endDate: options.endDate,
    });
    const result = await computeCashbookSummary(shopId, range, {
      typeFilter: options.typeFilter ?? 'all',
      method: options.method ?? 'all',
      page: 1,
      limit: Math.min(Math.max(options.limit ?? 10, 1), 25),
    });
    return {
      range: {
        startDate: range.start.toISOString(),
        endDate: range.end.toISOString(),
      },
      ...result,
    };
  },

  async createEntry(
    shopId: string,
    actorUserId: string,
    input: CreateCashbookEntryInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const entry = await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: input.entryType,
          paymentMethod: input.paymentMethod,
          amountPaisa: input.amountPaisa,
          categoryLabel: input.categoryLabel,
          note: input.note?.trim() || null,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CASHBOOK_ENTRY_CREATED',
        entityType: 'cashbook_entry',
        entityId: entry.id,
        metadata: {
          entryType: input.entryType,
          amountPaisa: input.amountPaisa,
        },
        ipAddress,
      });

      return entry;
    });
  },
};
