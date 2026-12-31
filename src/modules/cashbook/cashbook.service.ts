import { recordAuditLog } from '../../common/utils/audit';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type { CreateCashbookEntryInput } from './cashbook.schema';

export const cashbookService = {
  async getSummaryAndEntries(shopId: string, page: number, limit: number) {
    const where = { shopId, deletedAt: null };
    const [total, entries, grouped] = await Promise.all([
      prisma.cashbookEntry.count({ where }),
      prisma.cashbookEntry.findMany({
        where,
        orderBy: { entryAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.cashbookEntry.groupBy({
        by: ['paymentMethod', 'entryType'],
        where,
        _sum: { amountPaisa: true },
      }),
    ]);

    const balancesByMethod: Record<string, number> = {};
    for (const row of grouped) {
      const amount = row._sum.amountPaisa ?? 0;
      const signed = row.entryType === 'CASH_OUT' ? -amount : amount;
      balancesByMethod[row.paymentMethod] =
        (balancesByMethod[row.paymentMethod] ?? 0) + signed;
    }

    const totalCashPaisa = Object.values(balancesByMethod).reduce(
      (sum, val) => sum + val,
      0
    );

    return {
      totalCashPaisa,
      balancesByMethod,
      items: entries,
      meta: buildPaginationMeta(page, limit, total),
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
          note: input.note ?? null,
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
