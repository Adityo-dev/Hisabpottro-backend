import type { PaymentMethod } from '@prisma/client';

import { recordAuditLog } from '../../common/utils/audit';
import { getPresetDateRange } from '../../common/utils/dateRange.utils';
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

export const cashbookService = {
  async getSummaryAndEntries(shopId: string, query: CashbookQueryInput) {
    const range = getPresetDateRange(query.preset);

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

    const searchLower = query.search?.trim().toLowerCase() ?? '';
    const filtered = periodEntries.filter((entry) => {
      if (
        query.typeFilter === 'in' &&
        entry.entryType !== 'CASH_IN' &&
        entry.entryType !== 'OPENING'
      ) {
        return false;
      }
      if (query.typeFilter === 'out' && entry.entryType !== 'CASH_OUT') {
        return false;
      }
      if (query.method !== 'all' && entry.paymentMethod !== query.method) {
        return false;
      }
      if (!searchLower) return true;
      return (
        entry.categoryLabel.toLowerCase().includes(searchLower) ||
        (entry.note?.toLowerCase().includes(searchLower) ?? false) ||
        METHOD_SEARCH_LABELS[entry.paymentMethod].includes(searchLower)
      );
    });

    const start = (query.page - 1) * query.limit;
    const paged = filtered.slice(start, start + query.limit);

    return {
      preset: query.preset,
      totalCashPaisa,
      balancesByMethod,
      accounts,
      openingBalancePaisa,
      cashInPaisa,
      cashOutPaisa,
      netPeriodPaisa,
      closingBalancePaisa,
      items: paged,
      meta: buildPaginationMeta(query.page, query.limit, filtered.length),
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
