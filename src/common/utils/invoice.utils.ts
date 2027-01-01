import Decimal from 'decimal.js';

import type { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';

import { AppError } from '../errors/AppError';
import { convertToBaseUnitQuantity } from './calculations/inventory.calculation';
import { derivePaymentStatus } from './calculations/payment.calculation';
import { calculateReturnLineRefundPaisa } from './calculations/sales.calculation';

export type InvoiceFilterTab = 'all' | 'paid' | 'partial' | 'due' | 'returned';

export interface InvoiceLineForNetSummary {
  readonly id: string;
  readonly productId: string;
  readonly variantId?: string | null;
  readonly baseQuantity: number | Decimal;
  readonly displayQuantity: number | Decimal;
  readonly conversionFactor: number | Decimal;
  readonly costPricePaisa?: number;
  readonly netTotalPaisa: number;
}

export interface InvoiceNetItemSummary {
  readonly returnedDisplayQuantity: number;
  readonly returnedBaseQuantity: number;
  readonly netBaseQuantity: number;
  readonly netRevenuePaisa: number;
  readonly returnedValuePaisa: number;
}

export interface InvoiceNetSummary {
  readonly returnedValuePaisa: number;
  readonly cashRefundedPaisa: number;
  readonly netGrandTotalPaisa: number;
  readonly rawNetPaidPaisa: number;
  readonly netCollectedPaisa: number;
  readonly remainingDuePaisa: number;
  readonly effectivePaymentStatus: PaymentStatus;
  readonly itemSummaries: Map<string, InvoiceNetItemSummary>;
}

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

/**
 * Computes net-of-return invoice totals, remaining collectible/payable balance,
 * and net item quantities using return stock movements and cash return payments.
 */
export function computeInvoiceNetSummary(params: {
  readonly items: readonly InvoiceLineForNetSummary[];
  readonly subtotalPaisa: number;
  readonly grandTotalPaisa: number;
  readonly paidPaisa: number;
  readonly status: string;
  readonly returnMovements: readonly {
    readonly productId: string;
    readonly variantId?: string | null;
    readonly quantityDelta: number | Decimal;
  }[];
  readonly cashRefundedPaisa: number;
}): InvoiceNetSummary {
  const {
    items,
    subtotalPaisa,
    grandTotalPaisa,
    paidPaisa,
    status,
    returnMovements,
    cashRefundedPaisa,
  } = params;

  const returnedByItem = computeReturnedDisplayByItemId(items, returnMovements);
  const itemSummaries = new Map<string, InvoiceNetItemSummary>();
  let rawReturnedTotalPaisa = 0;

  for (const item of items) {
    const origDisplay = Math.max(0, Number(item.displayQuantity));
    const origBase = Math.max(0, Number(item.baseQuantity));
    const factor = Math.max(1, Number(item.conversionFactor));
    const returnedDisplay = Math.min(
      origDisplay,
      returnedByItem.get(item.id) ?? 0
    );
    const returnedBase = Math.min(
      origBase,
      convertToBaseUnitQuantity(returnedDisplay, factor)
    );
    const netBase = new Decimal(origBase)
      .minus(returnedBase)
      .clamp(0, origBase)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
      .toNumber();

    const itemReturnedValue =
      returnedDisplay > 0
        ? calculateReturnLineRefundPaisa({
            originalLineNetPaisa: item.netTotalPaisa,
            originalSubtotalPaisa: subtotalPaisa,
            originalGrandTotalPaisa: grandTotalPaisa,
            originalQty: origDisplay,
            returnQty: returnedDisplay,
          })
        : 0;

    rawReturnedTotalPaisa += itemReturnedValue;

    const lineReturnProportion =
      origDisplay > 0 && returnedDisplay > 0
        ? new Decimal(item.netTotalPaisa)
            .mul(returnedDisplay)
            .div(origDisplay)
            .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
            .toNumber()
        : 0;

    const netRevenuePaisa =
      status === 'void' || status === 'returned'
        ? 0
        : Math.max(0, item.netTotalPaisa - lineReturnProportion);

    itemSummaries.set(item.id, {
      returnedDisplayQuantity: returnedDisplay,
      returnedBaseQuantity: returnedBase,
      netBaseQuantity: netBase,
      netRevenuePaisa,
      returnedValuePaisa: itemReturnedValue,
    });
  }

  const safeGrandTotal = Math.max(0, Math.round(grandTotalPaisa));
  const safeCashRefund = Math.max(0, Math.round(cashRefundedPaisa));
  const safePaid = Math.max(0, Math.round(paidPaisa));

  const returnedValuePaisa =
    status === 'returned'
      ? safeGrandTotal
      : Math.min(safeGrandTotal, rawReturnedTotalPaisa);

  const netGrandTotalPaisa =
    status === 'void' || status === 'returned'
      ? 0
      : Math.max(0, safeGrandTotal - returnedValuePaisa);

  const rawNetPaidPaisa = Math.max(0, safePaid - safeCashRefund);
  const netCollectedPaisa = Math.min(netGrandTotalPaisa, rawNetPaidPaisa);
  const remainingDuePaisa =
    status === 'void' || status === 'returned'
      ? 0
      : Math.max(0, netGrandTotalPaisa - rawNetPaidPaisa);

  const effectivePaymentStatus = derivePaymentStatus(
    netGrandTotalPaisa,
    rawNetPaidPaisa
  );

  return {
    returnedValuePaisa,
    cashRefundedPaisa: safeCashRefund,
    netGrandTotalPaisa,
    rawNetPaidPaisa,
    netCollectedPaisa,
    remainingDuePaisa,
    effectivePaymentStatus,
    itemSummaries,
  };
}

/**
 * Batch-fetches return stock movements and cash return payments for multiple
 * partial_return invoices in a single round-trip (short-circuits when ids is empty).
 */
export async function loadInvoiceReturnContext(
  db: Pick<Prisma.TransactionClient, 'stockMovement' | 'payment'>,
  shopId: string,
  referenceType: 'sale_return' | 'purchase_return',
  referenceIds: readonly string[]
): Promise<{
  readonly movementsByRefId: Map<
    string,
    Array<{
      readonly productId: string;
      readonly variantId: string | null;
      readonly quantityDelta: Decimal;
    }>
  >;
  readonly cashRefundByRefId: Map<string, number>;
}> {
  const movementsByRefId = new Map<
    string,
    Array<{
      readonly productId: string;
      readonly variantId: string | null;
      readonly quantityDelta: Decimal;
    }>
  >();
  const cashRefundByRefId = new Map<string, number>();

  const uniqueIds = Array.from(new Set(referenceIds));
  if (uniqueIds.length === 0) {
    return { movementsByRefId, cashRefundByRefId };
  }

  const [movements, payments] = await Promise.all([
    db.stockMovement.findMany({
      where: {
        shopId,
        referenceType,
        referenceId: { in: uniqueIds },
        deletedAt: null,
      },
      select: {
        referenceId: true,
        productId: true,
        variantId: true,
        quantityDelta: true,
      },
    }),
    db.payment.findMany({
      where: {
        shopId,
        referenceType,
        referenceId: { in: uniqueIds },
        direction: referenceType === 'sale_return' ? 'out' : 'in',
        deletedAt: null,
      },
      select: {
        referenceId: true,
        amountPaisa: true,
      },
    }),
  ]);

  for (const mv of movements) {
    if (!mv.referenceId) continue;
    const list = movementsByRefId.get(mv.referenceId) ?? [];
    list.push({
      productId: mv.productId,
      variantId: mv.variantId,
      quantityDelta: mv.quantityDelta,
    });
    movementsByRefId.set(mv.referenceId, list);
  }

  for (const p of payments) {
    if (!p.referenceId) continue;
    cashRefundByRefId.set(
      p.referenceId,
      (cashRefundByRefId.get(p.referenceId) ?? 0) + p.amountPaisa
    );
  }

  return { movementsByRefId, cashRefundByRefId };
}
