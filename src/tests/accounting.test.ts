import { Decimal } from 'decimal.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    customer: { findFirst: vi.fn() },
    supplier: { findFirst: vi.fn() },
    ledgerEntry: { aggregate: vi.fn(), create: vi.fn() },
    sale: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), count: vi.fn() },
    purchase: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      aggregate: vi.fn(),
      update: vi.fn(),
    },
    expense: { findMany: vi.fn() },
    stockMovement: { findMany: vi.fn(), create: vi.fn() },
    payment: { findMany: vi.fn(), groupBy: vi.fn(), create: vi.fn() },
    cashbookEntry: { create: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

vi.mock('../config/prisma', () => ({
  prisma: prismaMock,
  disconnectPrisma: vi.fn(),
}));

import { AppError } from '../common/errors/AppError';
import { partiesService } from '../modules/parties/parties.service';
import { reportsService } from '../modules/reports/reports.service';
import { salesService } from '../modules/sales/sales.service';
import { buildPendingProposal } from '../modules/voice/voice.helpers';

describe('Accounting Integrity, Overpayment Prevention & Return Reconciliation', () => {
  const shopId = '11111111-1111-4111-8111-111111111111';
  const userId = '10000000-0000-4000-8000-000000000001';
  const custId = '70000000-0000-4000-8000-000000000001';
  const supId = '80000000-0000-4000-8000-000000000001';

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: 'pay-1' });
    prismaMock.ledgerEntry.create.mockResolvedValue({ id: 'le-1' });
    prismaMock.cashbookEntry.create.mockResolvedValue({ id: 'cb-1' });
    prismaMock.auditLog.create.mockResolvedValue({ id: 'audit-1' });
    prismaMock.stockMovement.findMany.mockResolvedValue([]);
    prismaMock.payment.findMany.mockResolvedValue([]);
  });

  it('blocks collecting 1000 when customer owes only 500 and blocks 0-due collection', async () => {
    prismaMock.customer.findFirst.mockResolvedValue({
      id: custId,
      shopId,
      name: 'রফিকুল ইসলাম',
    });

    // Customer has 500.00 (50000 paisa) net due
    prismaMock.ledgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { debitPaisa: 120000, creditPaisa: 70000 },
    });

    await expect(
      partiesService.addCustomerKhataEntry(shopId, userId, custId, {
        mode: 'collection',
        amountPaisa: 100000, // 1000.00 > 500.00
        method: 'cash',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    } satisfies Partial<AppError>);

    expect(prismaMock.payment.create).not.toHaveBeenCalled();

    // 0 due case
    prismaMock.ledgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { debitPaisa: 50000, creditPaisa: 50000 },
    });

    await expect(
      partiesService.addCustomerKhataEntry(shopId, userId, custId, {
        mode: 'collection',
        amountPaisa: 10000,
        method: 'cash',
      })
    ).rejects.toThrow('কোনো বকেয়া নেই');
  });

  it('settles open customer sale invoices FIFO on valid khata collection', async () => {
    prismaMock.customer.findFirst.mockResolvedValue({
      id: custId,
      shopId,
      name: 'রফিকুল ইসলাম',
    });
    prismaMock.ledgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { debitPaisa: 80000, creditPaisa: 30000 }, // 500 due
    });
    prismaMock.sale.findMany.mockResolvedValueOnce([
      {
        id: 'sale-1',
        subtotalPaisa: 30000,
        grandTotalPaisa: 30000,
        paidPaisa: 10000, // 200 due
        status: 'completed',
        items: [],
      },
      {
        id: 'sale-2',
        subtotalPaisa: 50000,
        grandTotalPaisa: 50000,
        paidPaisa: 20000, // 300 due
        status: 'completed',
        items: [],
      },
    ]);
    prismaMock.sale.update.mockResolvedValue({});

    await partiesService.addCustomerKhataEntry(shopId, userId, custId, {
      mode: 'collection',
      amountPaisa: 40000, // collects 400 out of 500
      method: 'bkash',
    });

    expect(prismaMock.sale.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'sale-1' },
      data: { paidPaisa: 30000, paymentStatus: 'paid' },
    });
    expect(prismaMock.sale.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'sale-2' },
      data: { paidPaisa: 40000, paymentStatus: 'partial' },
    });
  });

  it('blocks supplier overpayment and settles open purchases FIFO when valid', async () => {
    prismaMock.supplier.findFirst.mockResolvedValue({
      id: supId,
      shopId,
      companyName: 'মেসার্স করিম ট্রেডার্স',
    });

    // Supplier payable = 500.00 (50000)
    prismaMock.ledgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { creditPaisa: 90000, debitPaisa: 40000 },
    });

    await expect(
      partiesService.paySupplier(shopId, userId, supId, {
        amountPaisa: 100000, // 1000 > 500
        method: 'cash',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });

    expect(prismaMock.payment.create).not.toHaveBeenCalled();

    // Valid payment settles purchase invoice FIFO
    prismaMock.ledgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { creditPaisa: 50000, debitPaisa: 0 },
    });
    prismaMock.purchase.findMany.mockResolvedValueOnce([
      {
        id: 'pur-1',
        subtotalPaisa: 50000,
        grandTotalPaisa: 50000,
        paidPaisa: 0,
        status: 'completed',
        items: [],
      },
    ]);
    prismaMock.purchase.update.mockResolvedValue({});

    await partiesService.paySupplier(shopId, userId, supId, {
      amountPaisa: 50000,
      method: 'bank',
    });

    expect(prismaMock.purchase.update).toHaveBeenCalledWith({
      where: { id: 'pur-1' },
      data: { paidPaisa: 50000, paymentStatus: 'paid' },
    });
  });

  it('enforces due offset before cash refund on sale returns and settles invoice status', async () => {
    const baseSale = {
      id: 'sale-ret-1',
      shopId,
      invoiceNo: 'INV-0010',
      customerId: custId,
      subtotalPaisa: 100000,
      grandTotalPaisa: 100000,
      paidPaisa: 20000, // 800 due
      status: 'completed',
      items: [
        {
          id: 'si-1',
          productId: 'prod-1',
          variantId: null,
          productName: 'মিনিকেট চাল',
          unitName: 'বস্তা',
          baseQuantity: new Decimal(2),
          displayQuantity: new Decimal(2),
          conversionFactor: new Decimal(1),
          costPricePaisa: 40000,
          netTotalPaisa: 100000,
        },
      ],
    };

    prismaMock.sale.findFirst.mockResolvedValue(baseSale);

    // Returning 1 bag (500 value) when due is 800 => maxCashRefund = 0; requesting 500 cash must fail
    await expect(
      salesService.returnSale(shopId, userId, 'sale-ret-1', {
        lines: [{ saleItemId: 'si-1', returnQuantity: 1 }],
        refundPaisa: 50000,
        method: 'cash',
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Returning all 2 bags (1000 value) with 200 cash refund (800 offsets due) => valid & marks paid
    prismaMock.sale.update.mockResolvedValueOnce({
      ...baseSale,
      status: 'returned',
      paymentStatus: 'paid',
    });

    await salesService.returnSale(shopId, userId, 'sale-ret-1', {
      lines: [{ saleItemId: 'si-1', returnQuantity: 2 }],
      refundPaisa: 20000,
      method: 'cash',
    });

    expect(prismaMock.sale.update).toHaveBeenCalledWith({
      where: { id: 'sale-ret-1' },
      data: { status: 'returned', paymentStatus: 'paid' },
    });
  });

  it('deducts partial return quantities, revenue, and COGS in financial reports', async () => {
    prismaMock.sale.findMany.mockResolvedValueOnce([
      {
        id: 'sale-p1',
        subtotalPaisa: 100000,
        grandTotalPaisa: 100000,
        paidPaisa: 60000,
        status: 'partial_return',
        items: [
          {
            id: 'si-p1',
            productId: 'prod-1',
            variantId: null,
            productName: 'তেল',
            baseQuantity: new Decimal(10),
            displayQuantity: new Decimal(10),
            conversionFactor: new Decimal(1),
            costPricePaisa: 6000, // 60 Tk/unit -> total original COGS 600 Tk
            netTotalPaisa: 100000,
            product: { baseUnit: 'লিটার' },
          },
        ],
      },
    ]);
    prismaMock.stockMovement.findMany.mockResolvedValueOnce([
      {
        referenceId: 'sale-p1',
        productId: 'prod-1',
        variantId: null,
        quantityDelta: new Decimal(4), // 4 units returned
      },
    ]);
    prismaMock.payment.findMany.mockResolvedValueOnce([]);
    prismaMock.purchase.aggregate.mockResolvedValueOnce({
      _sum: { grandTotalPaisa: 0, paidPaisa: 0 },
      _count: { _all: 0 },
    });
    prismaMock.expense.findMany.mockResolvedValueOnce([]);
    prismaMock.payment.groupBy.mockResolvedValueOnce([]);
    prismaMock.sale.count.mockResolvedValueOnce(1);

    const report = await reportsService.getPeriodMetrics(shopId, {
      preset: 'month',
    });

    // Net sales = 1000 - 400 = 600 Tk (60000), Net COGS = 6 * 60 Tk = 360 Tk (36000), Gross profit = 240 Tk (24000)
    expect(report.totalSalesPaisa).toBe(60000);
    expect(report.totalCogsPaisa).toBe(36000);
    expect(report.grossProfitPaisa).toBe(24000);
    expect(report.totalDuePaisa).toBe(0);
    expect(report.topSellingProducts[0]?.quantitySold).toBe(6);
  });

  it('prevents voice assistant from proposing over-collection or over-payment', () => {
    const shopData = {
      shopName: 'মা-বাবা এন্টারপ্রাইজ',
      categories: [],
      customers: [
        {
          id: custId,
          name: 'হাজী আব্দুল বারেক',
          phone: '01711111111',
          currentDuePaisa: 50000, // 500 due
          totalPurchasePaisa: 100000,
        },
      ],
      suppliers: [
        {
          id: supId,
          name: 'করিম',
          companyName: 'আলম ট্রেডার্স',
          phone: '01811111111',
          currentPayablePaisa: 50000, // 500 payable
        },
      ],
    };

    const overCollect = buildPendingProposal({
      kind: 'collect_due',
      actorRole: 'owner',
      locale: 'bn',
      amountPaisa: 100000,
      paymentMethod: 'cash',
      partyQuery: 'বারেক',
      recognizedText: 'বারেক থেকে ১০০০ টাকা বাকি আদায়',
      source: 'rule',
      shopData,
    });
    expect(overCollect.pendingAction).toBeNull();
    expect(overCollect.replyText).toContain('৫০০.০০');

    const overPay = buildPendingProposal({
      kind: 'pay_supplier',
      actorRole: 'owner',
      locale: 'bn',
      amountPaisa: 100000,
      paymentMethod: 'cash',
      partyQuery: 'আলম ট্রেডার্স',
      recognizedText: 'আলম ট্রেডার্সকে ১০০০ টাকা পরিশোধ',
      source: 'rule',
      shopData,
    });
    expect(overPay.pendingAction).toBeNull();
    expect(overPay.replyText).toContain('৫০০.০০');
  });
});
