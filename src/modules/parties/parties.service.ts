import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { derivePaymentStatus } from '../../common/utils/calculations/payment.calculation';
import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import {
  computeInvoiceNetSummary,
  loadInvoiceReturnContext,
} from '../../common/utils/invoice.utils';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CreateCustomerInput,
  CreateSupplierInput,
  CustomerKhataEntryInput,
  SupplierPaymentInput,
  UpdateCustomerInput,
  UpdateSupplierInput,
} from './parties.schema';

type PartyKind = 'customer' | 'supplier';

function formatTakaError(paisa: number): string {
  return `৳ ${(Math.max(0, paisa) / 100).toFixed(2)}`;
}

async function allocateOpenInvoicesFifo(params: {
  readonly invoices: readonly {
    readonly id: string;
    readonly subtotalPaisa: number;
    readonly grandTotalPaisa: number;
    readonly paidPaisa: number;
    readonly status: string;
    readonly items: readonly {
      readonly id: string;
      readonly productId: string;
      readonly variantId: string | null;
      readonly baseQuantity: unknown;
      readonly displayQuantity: unknown;
      readonly conversionFactor: unknown;
      readonly netTotalPaisa: number;
    }[];
  }[];
  readonly totalAmountPaisa: number;
  readonly movementsByRefId: Map<
    string,
    Array<{
      readonly productId: string;
      readonly variantId: string | null;
      readonly quantityDelta: never;
    }>
  >;
  readonly cashRefundByRefId: Map<string, number>;
  readonly onUpdateInvoice: (
    invoiceId: string,
    nextPaidPaisa: number,
    nextPaymentStatus: ReturnType<typeof derivePaymentStatus>
  ) => Promise<void>;
}) {
  let remaining = params.totalAmountPaisa;
  for (const inv of params.invoices) {
    if (remaining <= 0) break;
    const summary = computeInvoiceNetSummary({
      items: inv.items as Parameters<typeof computeInvoiceNetSummary>[0]['items'],
      subtotalPaisa: inv.subtotalPaisa,
      grandTotalPaisa: inv.grandTotalPaisa,
      paidPaisa: inv.paidPaisa,
      status: inv.status,
      returnMovements: params.movementsByRefId.get(inv.id) ?? [],
      cashRefundedPaisa: params.cashRefundByRefId.get(inv.id) ?? 0,
    });
    if (summary.remainingDuePaisa <= 0) continue;

    const applied = Math.min(remaining, summary.remainingDuePaisa);
    remaining -= applied;

    const nextPaidPaisa = inv.paidPaisa + applied;
    const nextPaymentStatus = derivePaymentStatus(
      summary.netGrandTotalPaisa,
      summary.rawNetPaidPaisa + applied
    );
    await params.onUpdateInvoice(inv.id, nextPaidPaisa, nextPaymentStatus);
  }
}

async function buildLedgerTotalsMap(shopId: string, partyType: PartyKind) {
  const rows = await prisma.ledgerEntry.groupBy({
    by: ['partyId'],
    where: { shopId, partyType, deletedAt: null },
    _sum: { debitPaisa: true, creditPaisa: true },
  });

  const totals = new Map<string, { debitPaisa: number; creditPaisa: number }>();
  for (const row of rows) {
    totals.set(row.partyId, {
      debitPaisa: row._sum.debitPaisa ?? 0,
      creditPaisa: row._sum.creditPaisa ?? 0,
    });
  }
  return totals;
}

function buildPartySearchOr(
  search: string | undefined,
  textFields: readonly ('name' | 'companyName' | 'address')[]
) {
  const trimmed = search?.trim();
  if (!trimmed) return undefined;
  const normalizedPhone = normalizeDigitsToEnglish(trimmed);
  const orClauses: Record<string, unknown>[] = textFields.map((field) => ({
    [field]: { contains: trimmed, mode: 'insensitive' as const },
  }));
  orClauses.push({ phone: { contains: normalizedPhone } });
  if (normalizedPhone !== trimmed) {
    orClauses.push({ phone: { contains: trimmed } });
  }
  return orClauses;
}

async function fetchPartyPaymentsAndMethodMap(
  shopId: string,
  partyType: PartyKind,
  partyId: string,
  ledgerEntries: readonly { referenceType: string; referenceId: string }[]
) {
  const recentPayments = await prisma.payment.findMany({
    where: { shopId, partyType, partyId, deletedAt: null },
    orderBy: { paidAt: 'desc' },
    take: 200,
  });

  const paymentMethodMap = new Map<string, string>();
  for (const p of recentPayments) {
    paymentMethodMap.set(p.id, p.method);
  }

  const missingPaymentIds = Array.from(
    new Set(
      ledgerEntries
        .filter(
          (entry) =>
            entry.referenceType === 'payment' &&
            !paymentMethodMap.has(entry.referenceId)
        )
        .map((entry) => entry.referenceId)
    )
  );

  if (missingPaymentIds.length > 0) {
    const extraPayments = await prisma.payment.findMany({
      where: { shopId, id: { in: missingPaymentIds }, deletedAt: null },
      select: { id: true, method: true },
    });
    for (const p of extraPayments) {
      paymentMethodMap.set(p.id, p.method);
    }
  }

  const paymentHistory = recentPayments.slice(0, 60).map((p) => ({
    id: p.id,
    method: p.method,
    amountPaisa: p.amountPaisa,
    note: p.note,
    paidAt: p.paidAt,
  }));

  return { paymentMethodMap, paymentHistory };
}

export const partiesService = {
  async listCustomers(
    shopId: string,
    page: number,
    limit: number,
    search?: string,
    dueOnly = false
  ) {
    const [totalsMap, saleAgg] = await Promise.all([
      buildLedgerTotalsMap(shopId, 'customer'),
      prisma.sale.groupBy({
        by: ['customerId'],
        where: {
          shopId,
          deletedAt: null,
          status: { not: 'void' },
          customerId: { not: null },
        },
        _sum: { grandTotalPaisa: true },
        _count: { _all: true },
      }),
    ]);

    const saleStatsMap = new Map<
      string,
      { totalPurchasePaisa: number; saleCount: number }
    >();
    for (const row of saleAgg) {
      if (!row.customerId) continue;
      saleStatsMap.set(row.customerId, {
        totalPurchasePaisa: row._sum.grandTotalPaisa ?? 0,
        saleCount: row._count._all,
      });
    }

    const dueCustomerIds = dueOnly
      ? Array.from(totalsMap.entries())
          .filter(([, totals]) => totals.debitPaisa - totals.creditPaisa > 0)
          .map(([id]) => id)
      : undefined;

    const searchOr = buildPartySearchOr(search, ['name', 'address']);
    const where = {
      shopId,
      deletedAt: null,
      ...(dueOnly ? { id: { in: dueCustomerIds } } : {}),
      ...(searchOr ? { OR: searchOr } : {}),
    };

    const [total, customers] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: customers.map((c) => {
        const totals = totalsMap.get(c.id) ?? { debitPaisa: 0, creditPaisa: 0 };
        const saleStats = saleStatsMap.get(c.id) ?? {
          totalPurchasePaisa: 0,
          saleCount: 0,
        };
        return {
          ...c,
          totalPurchasePaisa: saleStats.totalPurchasePaisa,
          totalDebitPaisa: totals.debitPaisa,
          totalPaidPaisa: totals.creditPaisa,
          currentDuePaisa: Math.max(0, totals.debitPaisa - totals.creditPaisa),
          saleCount: saleStats.saleCount,
        };
      }),
      meta: buildPaginationMeta(page, limit, total),
    };
  },

  async getCustomerLedger(shopId: string, customerId: string) {
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, shopId, deletedAt: null },
    });
    if (!customer) {
      throw AppError.notFound('কাস্টমার পাওয়া যায়নি');
    }

    const [rawEntries, saleAgg] = await Promise.all([
      prisma.ledgerEntry.findMany({
        where: {
          shopId,
          partyType: 'customer',
          partyId: customerId,
          deletedAt: null,
        },
        orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.sale.aggregate({
        where: {
          shopId,
          customerId,
          deletedAt: null,
          status: { not: 'void' },
        },
        _sum: { grandTotalPaisa: true },
        _count: { _all: true },
      }),
    ]);

    const saleIds = Array.from(
      new Set(
        rawEntries
          .filter((entry) => entry.referenceType === 'sale')
          .map((entry) => entry.referenceId)
      )
    );

    const [{ paymentMethodMap, paymentHistory }, sales] = await Promise.all([
      fetchPartyPaymentsAndMethodMap(shopId, 'customer', customerId, rawEntries),
      saleIds.length > 0
        ? prisma.sale.findMany({
            where: { shopId, id: { in: saleIds }, deletedAt: null },
            select: { id: true, invoiceNo: true },
          })
        : Promise.resolve([]),
    ]);

    const saleInvoiceMap = new Map<string, string>();
    for (const sale of sales) {
      saleInvoiceMap.set(sale.id, sale.invoiceNo);
    }

    let totalDebitPaisa = 0;
    let totalCreditPaisa = 0;
    let runningBalancePaisa = 0;
    const chronological = rawEntries.map((entry) => {
      totalDebitPaisa += entry.debitPaisa;
      totalCreditPaisa += entry.creditPaisa;
      runningBalancePaisa += entry.debitPaisa - entry.creditPaisa;
      return {
        ...entry,
        runningBalancePaisa,
        paymentMethod:
          entry.referenceType === 'payment'
            ? (paymentMethodMap.get(entry.referenceId) ?? null)
            : null,
        invoiceNo:
          entry.referenceType === 'sale'
            ? (saleInvoiceMap.get(entry.referenceId) ?? null)
            : null,
      };
    });

    const currentDuePaisa = Math.max(0, totalDebitPaisa - totalCreditPaisa);
    const totalPurchasePaisa = saleAgg._sum.grandTotalPaisa ?? 0;
    const saleCount = saleAgg._count._all;

    return {
      customer: {
        ...customer,
        totalPurchasePaisa,
        totalDebitPaisa,
        totalPaidPaisa: totalCreditPaisa,
        currentDuePaisa,
        saleCount,
      },
      totalDebitPaisa,
      totalCreditPaisa,
      totalPaidPaisa: totalCreditPaisa,
      totalPurchasePaisa,
      saleCount,
      currentDuePaisa,
      entries: chronological.reverse(),
      paymentHistory,
    };
  },

  async createCustomer(
    shopId: string,
    actorUserId: string,
    input: CreateCustomerInput
  ) {
    return prisma.$transaction(async (tx) => {
      const customer = await tx.customer.create({
        data: {
          shopId,
          name: input.name,
          phone: input.phone,
          address: input.address,
          notes: input.notes ?? null,
        },
      });

      if (input.openingDuePaisa > 0) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: customer.id,
            entryType: 'OPENING_BALANCE',
            debitPaisa: input.openingDuePaisa,
            creditPaisa: 0,
            referenceType: 'opening_balance',
            referenceId: customer.id,
            note: 'পূর্বের বাকি জের',
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CUSTOMER_CREATED',
        entityType: 'customer',
        entityId: customer.id,
      });

        return {
          ...customer,
          totalPurchasePaisa: 0,
          totalDebitPaisa: input.openingDuePaisa,
          totalPaidPaisa: 0,
          currentDuePaisa: input.openingDuePaisa,
          saleCount: 0,
        };
    });
  },

  async updateCustomer(
    shopId: string,
    actorUserId: string,
    customerId: string,
    input: UpdateCustomerInput
  ) {
    const existing = await prisma.customer.findFirst({
      where: { id: customerId, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('কাস্টমার পাওয়া যায়নি');
    }

    return prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id: customerId },
        data: input,
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'CUSTOMER_UPDATED',
        entityType: 'customer',
        entityId: customerId,
      });
      return updated;
    });
  },

  async addCustomerKhataEntry(
    shopId: string,
    actorUserId: string,
    customerId: string,
    input: CustomerKhataEntryInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, shopId, deletedAt: null },
      });
      if (!customer) {
        throw AppError.notFound('কাস্টমার পাওয়া যায়নি');
      }

      const now = new Date();
      if (input.mode === 'due') {
        const dueNote = input.note?.trim() || 'সরাসরি খাতা বাকি';
        const entry = await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'customer',
            partyId: customer.id,
            entryType: 'KHATA_DUE',
            debitPaisa: input.amountPaisa,
            creditPaisa: 0,
            referenceType: 'khata_due',
            referenceId: customer.id,
            note: dueNote,
            entryDate: now,
          },
        });
        await recordAuditLog(tx, {
          shopId,
          actorUserId,
          action: 'KHATA_DUE_ADDED',
          entityType: 'ledger_entry',
          entityId: entry.id,
          metadata: { customerId: customer.id, amountPaisa: input.amountPaisa },
          ipAddress,
        });
        return entry;
      }

      const ledgerAgg = await tx.ledgerEntry.aggregate({
        where: {
          shopId,
          partyType: 'customer',
          partyId: customer.id,
          deletedAt: null,
        },
        _sum: { debitPaisa: true, creditPaisa: true },
      });
      const currentDuePaisa = Math.max(
        0,
        (ledgerAgg._sum.debitPaisa ?? 0) - (ledgerAgg._sum.creditPaisa ?? 0)
      );
      if (currentDuePaisa <= 0) {
        throw AppError.badRequest('এই কাস্টমারের কোনো বকেয়া নেই');
      }
      if (input.amountPaisa > currentDuePaisa) {
        throw AppError.badRequest(
          `বর্তমান বকেয়ার (${formatTakaError(currentDuePaisa)}) চেয়ে বেশি টাকা আদায় করা যাবে না`
        );
      }

      const collectionNote = input.note?.trim() || 'বাকি আদায়';
      const payment = await tx.payment.create({
        data: {
          shopId,
          partyType: 'customer',
          partyId: customer.id,
          referenceType: 'due_collection',
          referenceId: customer.id,
          direction: 'in',
          method: input.method,
          amountPaisa: input.amountPaisa,
          note: collectionNote,
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

      const openSales = await tx.sale.findMany({
        where: {
          shopId,
          customerId: customer.id,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          paymentStatus: { in: ['due', 'partial'] },
        },
        orderBy: [{ soldAt: 'asc' }, { createdAt: 'asc' }],
        include: { items: { where: { deletedAt: null } } },
      });

      if (openSales.length > 0) {
        const partialIds = openSales
          .filter((s) => s.status === 'partial_return')
          .map((s) => s.id);
        const { movementsByRefId, cashRefundByRefId } =
          await loadInvoiceReturnContext(tx, shopId, 'sale_return', partialIds);

        await allocateOpenInvoicesFifo({
          invoices: openSales,
          totalAmountPaisa: input.amountPaisa,
          movementsByRefId: movementsByRefId as never,
          cashRefundByRefId,
          onUpdateInvoice: async (saleId, nextPaidPaisa, nextPaymentStatus) => {
            await tx.sale.update({
              where: { id: saleId },
              data: { paidPaisa: nextPaidPaisa, paymentStatus: nextPaymentStatus },
            });
          },
        });
      }

      const ledger = await tx.ledgerEntry.create({
        data: {
          shopId,
          partyType: 'customer',
          partyId: customer.id,
          entryType: 'DUE_COLLECTION',
          debitPaisa: 0,
          creditPaisa: input.amountPaisa,
          referenceType: 'payment',
          referenceId: payment.id,
          note: collectionNote,
          entryDate: now,
        },
      });

      await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: 'CASH_IN',
          paymentMethod: input.method,
          amountPaisa: input.amountPaisa,
          categoryLabel: 'বাকি আদায়',
          referenceType: 'payment',
          referenceId: payment.id,
          note: customer.name,
          entryAt: now,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'DUE_COLLECTED',
        entityType: 'payment',
        entityId: payment.id,
        metadata: { customerId: customer.id, amountPaisa: input.amountPaisa },
        ipAddress,
      });

      return { payment, ledger };
    });
  },

  async listSuppliers(
    shopId: string,
    page: number,
    limit: number,
    search?: string,
    payableOnly = false
  ) {
    const [totalsMap, purchaseAgg] = await Promise.all([
      buildLedgerTotalsMap(shopId, 'supplier'),
      prisma.purchase.groupBy({
        by: ['supplierId'],
        where: {
          shopId,
          deletedAt: null,
          status: { not: 'void' },
        },
        _sum: { grandTotalPaisa: true },
        _count: { _all: true },
      }),
    ]);

    const purchaseStatsMap = new Map<
      string,
      { totalPurchasePaisa: number; purchaseCount: number }
    >();
    for (const row of purchaseAgg) {
      purchaseStatsMap.set(row.supplierId, {
        totalPurchasePaisa: row._sum.grandTotalPaisa ?? 0,
        purchaseCount: row._count._all,
      });
    }

    const payableSupplierIds = payableOnly
      ? Array.from(totalsMap.entries())
          .filter(([, totals]) => totals.creditPaisa - totals.debitPaisa > 0)
          .map(([id]) => id)
      : undefined;

    const searchOr = buildPartySearchOr(search, ['name', 'companyName', 'address']);
    const where = {
      shopId,
      deletedAt: null,
      ...(payableOnly ? { id: { in: payableSupplierIds } } : {}),
      ...(searchOr ? { OR: searchOr } : {}),
    };

    const [total, suppliers] = await Promise.all([
      prisma.supplier.count({ where }),
      prisma.supplier.findMany({
        where,
        orderBy: { companyName: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      items: suppliers.map((s) => {
        const totals = totalsMap.get(s.id) ?? { debitPaisa: 0, creditPaisa: 0 };
        const purchaseStats = purchaseStatsMap.get(s.id) ?? {
          totalPurchasePaisa: 0,
          purchaseCount: 0,
        };
        return {
          ...s,
          totalPurchasePaisa: purchaseStats.totalPurchasePaisa,
          totalPaidPaisa: totals.debitPaisa,
          currentPayablePaisa: Math.max(0, totals.creditPaisa - totals.debitPaisa),
          purchaseCount: purchaseStats.purchaseCount,
        };
      }),
      meta: buildPaginationMeta(page, limit, total),
    };
  },

  async getSupplierLedger(shopId: string, supplierId: string) {
    const supplier = await prisma.supplier.findFirst({
      where: { id: supplierId, shopId, deletedAt: null },
    });
    if (!supplier) {
      throw AppError.notFound('সাপ্লায়ার পাওয়া যায়নি');
    }

    const [rawEntries, purchaseAgg] = await Promise.all([
      prisma.ledgerEntry.findMany({
        where: {
          shopId,
          partyType: 'supplier',
          partyId: supplierId,
          deletedAt: null,
        },
        orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.purchase.aggregate({
        where: {
          shopId,
          supplierId,
          deletedAt: null,
          status: { not: 'void' },
        },
        _sum: { grandTotalPaisa: true },
        _count: { _all: true },
      }),
    ]);

    const { paymentMethodMap, paymentHistory } =
      await fetchPartyPaymentsAndMethodMap(
        shopId,
        'supplier',
        supplierId,
        rawEntries
      );

    let totalCreditPaisa = 0;
    let totalDebitPaisa = 0;
    let runningPayablePaisa = 0;
    const chronological = rawEntries.map((entry) => {
      totalCreditPaisa += entry.creditPaisa;
      totalDebitPaisa += entry.debitPaisa;
      runningPayablePaisa += entry.creditPaisa - entry.debitPaisa;
      return {
        ...entry,
        runningPayablePaisa,
        paymentMethod:
          entry.referenceType === 'payment'
            ? (paymentMethodMap.get(entry.referenceId) ?? null)
            : null,
      };
    });

    const currentPayablePaisa = Math.max(0, totalCreditPaisa - totalDebitPaisa);
    const totalPurchasePaisa = purchaseAgg._sum.grandTotalPaisa ?? 0;
    const purchaseCount = purchaseAgg._count._all;

    return {
      supplier: {
        ...supplier,
        totalPurchasePaisa,
        totalPaidPaisa: totalDebitPaisa,
        currentPayablePaisa,
        purchaseCount,
      },
      totalCreditPaisa,
      totalDebitPaisa,
      totalPaidPaisa: totalDebitPaisa,
      totalPurchasePaisa,
      purchaseCount,
      currentPayablePaisa,
      entries: chronological.reverse(),
      paymentHistory,
    };
  },

  async createSupplier(
    shopId: string,
    actorUserId: string,
    input: CreateSupplierInput
  ) {
    return prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.create({
        data: {
          shopId,
          name: input.name,
          companyName: input.companyName,
          phone: input.phone,
          address: input.address,
          notes: input.notes ?? null,
        },
      });

      if (input.openingPayablePaisa > 0) {
        await tx.ledgerEntry.create({
          data: {
            shopId,
            partyType: 'supplier',
            partyId: supplier.id,
            entryType: 'OPENING_BALANCE',
            debitPaisa: 0,
            creditPaisa: input.openingPayablePaisa,
            referenceType: 'opening_balance',
            referenceId: supplier.id,
            note: 'পূর্বের দেনা জের',
          },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SUPPLIER_CREATED',
        entityType: 'supplier',
        entityId: supplier.id,
      });

      return {
        ...supplier,
        totalPurchasePaisa: 0,
        totalPaidPaisa: 0,
        currentPayablePaisa: input.openingPayablePaisa,
        purchaseCount: 0,
      };
    });
  },

  async updateSupplier(
    shopId: string,
    actorUserId: string,
    supplierId: string,
    input: UpdateSupplierInput
  ) {
    const existing = await prisma.supplier.findFirst({
      where: { id: supplierId, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('সাপ্লায়ার পাওয়া যায়নি');
    }
    return prisma.$transaction(async (tx) => {
      const updated = await tx.supplier.update({
        where: { id: supplierId },
        data: input,
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SUPPLIER_UPDATED',
        entityType: 'supplier',
        entityId: supplierId,
      });
      return updated;
    });
  },

  async paySupplier(
    shopId: string,
    actorUserId: string,
    supplierId: string,
    input: SupplierPaymentInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: supplierId, shopId, deletedAt: null },
      });
      if (!supplier) {
        throw AppError.notFound('সাপ্লায়ার পাওয়া যায়নি');
      }

      const ledgerAgg = await tx.ledgerEntry.aggregate({
        where: {
          shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          deletedAt: null,
        },
        _sum: { debitPaisa: true, creditPaisa: true },
      });
      const currentPayablePaisa = Math.max(
        0,
        (ledgerAgg._sum.creditPaisa ?? 0) - (ledgerAgg._sum.debitPaisa ?? 0)
      );
      if (currentPayablePaisa <= 0) {
        throw AppError.badRequest('এই সাপ্লায়ারের কোনো বকেয়া দেনা নেই');
      }
      if (input.amountPaisa > currentPayablePaisa) {
        throw AppError.badRequest(
          `বর্তমান দেনার (${formatTakaError(currentPayablePaisa)}) চেয়ে বেশি টাকা পরিশোধ করা যাবে না`
        );
      }

      const now = new Date();
      const paymentNote = input.note?.trim() || 'সাপ্লায়ার দেনা পরিশোধ';
      const payment = await tx.payment.create({
        data: {
          shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          referenceType: 'supplier_payment',
          referenceId: supplier.id,
          direction: 'out',
          method: input.method,
          amountPaisa: input.amountPaisa,
          note: paymentNote,
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

      const openPurchases = await tx.purchase.findMany({
        where: {
          shopId,
          supplierId: supplier.id,
          deletedAt: null,
          status: { in: ['completed', 'partial_return'] },
          paymentStatus: { in: ['due', 'partial'] },
        },
        orderBy: [{ purchasedAt: 'asc' }, { createdAt: 'asc' }],
        include: { items: { where: { deletedAt: null } } },
      });

      if (openPurchases.length > 0) {
        const partialIds = openPurchases
          .filter((p) => p.status === 'partial_return')
          .map((p) => p.id);
        const { movementsByRefId, cashRefundByRefId } =
          await loadInvoiceReturnContext(
            tx,
            shopId,
            'purchase_return',
            partialIds
          );

        await allocateOpenInvoicesFifo({
          invoices: openPurchases,
          totalAmountPaisa: input.amountPaisa,
          movementsByRefId: movementsByRefId as never,
          cashRefundByRefId,
          onUpdateInvoice: async (
            purchaseId,
            nextPaidPaisa,
            nextPaymentStatus
          ) => {
            await tx.purchase.update({
              where: { id: purchaseId },
              data: { paidPaisa: nextPaidPaisa, paymentStatus: nextPaymentStatus },
            });
          },
        });
      }

      const ledger = await tx.ledgerEntry.create({
        data: {
          shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          entryType: 'SUPPLIER_PAYMENT',
          debitPaisa: input.amountPaisa,
          creditPaisa: 0,
          referenceType: 'payment',
          referenceId: payment.id,
          note: paymentNote,
          entryDate: now,
        },
      });

      await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: 'CASH_OUT',
          paymentMethod: input.method,
          amountPaisa: input.amountPaisa,
          categoryLabel: 'সাপ্লায়ার পরিশোধ',
          referenceType: 'payment',
          referenceId: payment.id,
          note: supplier.companyName,
          entryAt: now,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SUPPLIER_PAID',
        entityType: 'payment',
        entityId: payment.id,
        metadata: { supplierId: supplier.id, amountPaisa: input.amountPaisa },
        ipAddress,
      });

      return { payment, ledger };
    });
  },
};
