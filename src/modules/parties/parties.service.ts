import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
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

export const partiesService = {
  async listCustomers(
    shopId: string,
    page: number,
    limit: number,
    search?: string
  ) {
    const where = {
      shopId,
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { phone: { contains: search } },
            ],
          }
        : {}),
    };

    const [total, customers, ledgerAgg] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'customer', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
    ]);

    const dueMap = new Map<string, number>();
    for (const row of ledgerAgg) {
      const net =
        (row._sum.debitPaisa ?? 0) - (row._sum.creditPaisa ?? 0);
      dueMap.set(row.partyId, Math.max(0, net));
    }

    return {
      items: customers.map((c) => ({
        ...c,
        currentDuePaisa: dueMap.get(c.id) ?? 0,
      })),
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

    const entries = await prisma.ledgerEntry.findMany({
      where: { shopId, partyType: 'customer', partyId: customerId, deletedAt: null },
      orderBy: { entryDate: 'desc' },
    });

    let totalDebitPaisa = 0;
    let totalCreditPaisa = 0;
    for (const entry of entries) {
      totalDebitPaisa += entry.debitPaisa;
      totalCreditPaisa += entry.creditPaisa;
    }

    return {
      customer,
      totalDebitPaisa,
      totalCreditPaisa,
      currentDuePaisa: Math.max(0, totalDebitPaisa - totalCreditPaisa),
      entries,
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

      return { ...customer, currentDuePaisa: input.openingDuePaisa };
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
            note: input.note ?? 'সরাসরি খাতা বাকি',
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
          note: input.note ?? 'বাকি আদায়',
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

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
          note: input.note ?? 'বাকি আদায়',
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
    search?: string
  ) {
    const where = {
      shopId,
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              {
                companyName: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
              { phone: { contains: search } },
            ],
          }
        : {}),
    };

    const [total, suppliers, ledgerAgg] = await Promise.all([
      prisma.supplier.count({ where }),
      prisma.supplier.findMany({
        where,
        orderBy: { companyName: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ledgerEntry.groupBy({
        by: ['partyId'],
        where: { shopId, partyType: 'supplier', deletedAt: null },
        _sum: { debitPaisa: true, creditPaisa: true },
      }),
    ]);

    const payableMap = new Map<string, number>();
    for (const row of ledgerAgg) {
      const net =
        (row._sum.creditPaisa ?? 0) - (row._sum.debitPaisa ?? 0);
      payableMap.set(row.partyId, Math.max(0, net));
    }

    return {
      items: suppliers.map((s) => ({
        ...s,
        currentPayablePaisa: payableMap.get(s.id) ?? 0,
      })),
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

    const entries = await prisma.ledgerEntry.findMany({
      where: { shopId, partyType: 'supplier', partyId: supplierId, deletedAt: null },
      orderBy: { entryDate: 'desc' },
    });

    let totalCreditPaisa = 0;
    let totalDebitPaisa = 0;
    for (const entry of entries) {
      totalCreditPaisa += entry.creditPaisa;
      totalDebitPaisa += entry.debitPaisa;
    }

    return {
      supplier,
      totalCreditPaisa,
      totalDebitPaisa,
      currentPayablePaisa: Math.max(0, totalCreditPaisa - totalDebitPaisa),
      entries,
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

      return { ...supplier, currentPayablePaisa: input.openingPayablePaisa };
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

      const now = new Date();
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
          note: input.note ?? 'সাপ্লায়ার দেনা পরিশোধ',
          paidAt: now,
          recordedBy: actorUserId,
        },
      });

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
          note: input.note ?? 'সাপ্লায়ার পরিশোধ',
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
