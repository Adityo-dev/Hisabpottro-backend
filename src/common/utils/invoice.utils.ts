import Decimal from 'decimal.js';

import type { PaymentMethod } from '@prisma/client';

import { AppError } from '../errors/AppError';

export type InvoiceFilterTab = 'all' | 'paid' | 'partial' | 'due' | 'returned';

export interface InvoicePaymentInput {
  readonly method: PaymentMethod;
  readonly amountPaisa: number;
}

export function buildInvoiceFilterWhere(params: {
  readonly filter?: InvoiceFilterTab;
  readonly paymentStatus?: 'paid' | 'partial' | 'due';
  readonly status?: 'completed' | 'returned' | 'partial_return' | 'void';
}) {
  const filter = params.filter;
  return {
    ...(params.paymentStatus ? { paymentStatus: params.paymentStatus } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(!params.paymentStatus && filter === 'paid'
      ? { paymentStatus: 'paid' as const }
      : {}),
    ...(!params.paymentStatus && filter === 'partial'
      ? { paymentStatus: 'partial' as const }
      : {}),
    ...(!params.paymentStatus && filter === 'due'
      ? { paymentStatus: 'due' as const }
      : {}),
    ...(!params.status && filter === 'returned'
      ? { status: { in: ['returned' as const, 'partial_return' as const] } }
      : {}),
  };
}

export function allocateInvoicePayments(params: {
  readonly payments?: readonly InvoicePaymentInput[];
  readonly fallbackPaidPaisa?: number;
  readonly fallbackMethod?: PaymentMethod;
  readonly grandTotalPaisa: number;
}): {
  readonly totalPaidPaisa: number;
  readonly allocatedPayments: readonly InvoicePaymentInput[];
} {
  const maxPayable = Math.max(0, Math.round(params.grandTotalPaisa));
  const rawList: InvoicePaymentInput[] =
    params.payments && params.payments.length > 0
      ? params.payments.map((p) => ({
          method: p.method,
          amountPaisa: Math.max(0, Math.round(p.amountPaisa)),
        }))
      : (params.fallbackPaidPaisa ?? 0) > 0
        ? [
            {
              method: params.fallbackMethod ?? 'cash',
              amountPaisa: Math.max(
                0,
                Math.round(params.fallbackPaidPaisa ?? 0)
              ),
            },
          ]
        : [];

  let remainingCap = maxPayable;
  const allocated: InvoicePaymentInput[] = [];
  for (const item of rawList) {
    if (item.amountPaisa <= 0 || remainingCap <= 0) continue;
    const chunk = Math.min(remainingCap, item.amountPaisa);
    remainingCap -= chunk;
    allocated.push({ method: item.method, amountPaisa: chunk });
  }

  return {
    totalPaidPaisa: maxPayable - remainingCap,
    allocatedPayments: allocated,
  };
}

export function parseOptionalExpiryDate(
  raw: string | null | undefined
): Date | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00.000Z`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.badRequest('মেয়াদ উত্তীর্ণের তারিখ সঠিক নয়');
  }
  return parsed;
}

export function computeReturnedDisplayByItemId(
  items: readonly {
    readonly id: string;
    readonly productId: string;
    readonly variantId?: string | null;
    readonly baseQuantity: number | Decimal;
    readonly conversionFactor: number | Decimal;
  }[],
  returnMovements: readonly {
    readonly productId: string;
    readonly variantId?: string | null;
    readonly quantityDelta: number | Decimal;
  }[]
): Map<string, number> {
  const poolByKey = new Map<string, Decimal>();
  for (const mv of returnMovements) {
    const key = `${mv.productId}::${mv.variantId ?? ''}`;
    const qty = new Decimal(mv.quantityDelta.toString()).abs();
    poolByKey.set(key, (poolByKey.get(key) ?? new Decimal(0)).add(qty));
  }

  const returnedMap = new Map<string, number>();
  for (const item of items) {
    const key = `${item.productId}::${item.variantId ?? ''}`;
    const remainingPool = poolByKey.get(key) ?? new Decimal(0);
    const lineBase = new Decimal(item.baseQuantity.toString());
    const allocatedBase = Decimal.min(lineBase, remainingPool);
    poolByKey.set(key, remainingPool.sub(allocatedBase));

    const factor = Decimal.max(
      1,
      new Decimal(item.conversionFactor.toString())
    );
    const displayReturned = allocatedBase
      .div(factor)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toNumber();
    returnedMap.set(item.id, displayReturned);
  }

  return returnedMap;
}
