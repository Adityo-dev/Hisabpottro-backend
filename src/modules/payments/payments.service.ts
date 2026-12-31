import type { PaymentMethod } from '@prisma/client';

import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import { prisma } from '../../config/prisma';
import type { PaymentsQueryInput } from './payments.schema';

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

export const paymentsService = {
  async getPaymentsOverview(shopId: string, query: PaymentsQueryInput) {
    const [grouped, recentPayments, customers, suppliers] = await Promise.all([
      prisma.payment.groupBy({
        by: ['method', 'direction'],
        where: { shopId, deletedAt: null },
        _sum: { amountPaisa: true },
        _count: { _all: true },
      }),
      prisma.payment.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { paidAt: 'desc' },
        take: 200,
      }),
      prisma.customer.findMany({
        where: { shopId, deletedAt: null },
        select: { id: true, name: true },
      }),
      prisma.supplier.findMany({
        where: { shopId, deletedAt: null },
        select: { id: true, companyName: true },
      }),
    ]);

    const bucketMap = new Map<
      PaymentMethod,
      { totalIn: number; totalOut: number; count: number }
    >();
    for (const method of METHOD_LIST) {
      bucketMap.set(method, { totalIn: 0, totalOut: 0, count: 0 });
    }

    let totalInPaisa = 0;
    let totalOutPaisa = 0;

    for (const row of grouped) {
      const amount = row._sum.amountPaisa ?? 0;
      const count = row._count._all;
      const bucket = bucketMap.get(row.method) ?? {
        totalIn: 0,
        totalOut: 0,
        count: 0,
      };
      if (row.direction === 'out') {
        totalOutPaisa += amount;
        bucket.totalOut += amount;
      } else {
        totalInPaisa += amount;
        bucket.totalIn += amount;
      }
      bucket.count += count;
      bucketMap.set(row.method, bucket);
    }

    const accounts = METHOD_LIST.map((code) => {
      const bucket = bucketMap.get(code) ?? { totalIn: 0, totalOut: 0, count: 0 };
      return {
        method: code,
        totalInPaisa: bucket.totalIn,
        totalOutPaisa: bucket.totalOut,
        netPaisa: bucket.totalIn - bucket.totalOut,
        txCount: bucket.count,
      };
    });

    const customerMap = new Map(customers.map((c) => [c.id, c.name]));
    const supplierMap = new Map(suppliers.map((s) => [s.id, s.companyName]));

    const searchText = query.search?.trim()
      ? normalizeDigitsToEnglish(query.search.trim()).toLowerCase()
      : '';

    const records = recentPayments
      .map((row) => {
        const direction: 'in' | 'out' = row.direction === 'out' ? 'out' : 'in';
        const partyName =
          row.partyType === 'customer' && row.partyId
            ? (customerMap.get(row.partyId) ?? null)
            : row.partyType === 'supplier' && row.partyId
              ? (supplierMap.get(row.partyId) ?? null)
              : null;

        return {
          id: row.id,
          partyType: row.partyType,
          partyId: row.partyId,
          partyName,
          referenceType: row.referenceType,
          referenceId: row.referenceId,
          direction,
          method: row.method,
          amountPaisa: Math.round(row.amountPaisa),
          note: row.note,
          paidAt: row.paidAt,
        };
      })
      .filter((item) => {
        if (query.direction !== 'all' && item.direction !== query.direction) {
          return false;
        }
        if (query.method !== 'all' && item.method !== query.method) {
          return false;
        }
        if (!searchText) return true;
        return (
          METHOD_SEARCH_LABELS[item.method].includes(searchText) ||
          (item.partyName?.toLowerCase().includes(searchText) ?? false) ||
          (item.note?.toLowerCase().includes(searchText) ?? false)
        );
      })
      .slice(0, query.limit);

    return {
      totalInPaisa,
      totalOutPaisa,
      netPaisa: totalInPaisa - totalOutPaisa,
      accounts,
      records,
    };
  },
};
