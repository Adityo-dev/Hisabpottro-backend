import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
    user: { findFirst: vi.fn() },
    shop: { findFirst: vi.fn() },
    expenseCategory: { findMany: vi.fn(), findFirst: vi.fn() },
    expense: { groupBy: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    customer: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    supplier: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    product: { findMany: vi.fn() },
    ledgerEntry: { groupBy: vi.fn(), create: vi.fn() },
    sale: { groupBy: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    purchase: { groupBy: vi.fn(), aggregate: vi.fn(), findMany: vi.fn() },
    stockMovement: { groupBy: vi.fn(), findMany: vi.fn() },
    cashbookEntry: { groupBy: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    payment: { create: vi.fn(), groupBy: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

vi.mock('../config/prisma', () => ({
  prisma: prismaMock,
  disconnectPrisma: vi.fn(),
}));

import { createApp } from '../app';
import { AppError } from '../common/errors/AppError';
import { env } from '../config/env';
import * as voiceNlu from '../modules/voice/voice.nlu';
import {
  detectPaymentMethod,
  parseVoiceCommandDeterministic,
} from '../modules/voice/voice.nlu';
import { interpretVoiceSchema } from '../modules/voice/voice.schema';
import { createVoiceToolExecutor } from '../modules/voice/voice.tools';
import * as voiceTts from '../modules/voice/voice.tts';
import { formatTextForHumanSpeech } from '../modules/voice/voice.tts';

function signToken(params: {
  readonly userId: string;
  readonly shopId: string;
  readonly role: 'owner' | 'manager' | 'cashier' | 'staff';
}): string {
  return jwt.sign(
    {
      sub: params.userId,
      sid: params.shopId,
      role: params.role,
      tv: 0,
      type: 'access',
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '15m',
      issuer: 'hisabpottro-api',
      audience: 'hisabpottro-client',
    }
  );
}

describe('Voice Assistant NLU, Schema, RBAC & API', () => {
  const app = createApp();
  const shopId = '11111111-1111-4111-8111-111111111111';
  const userId = '10000000-0000-4000-8000-000000000001';
  const catId = '30000000-0000-4000-8000-000000000001';
  const custId = '70000000-0000-4000-8000-000000000001';
  const supId = '80000000-0000-4000-8000-000000000001';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(voiceNlu, 'interpretWithGemini').mockResolvedValue(null);
    vi.spyOn(voiceTts, 'synthesizeSpeechWithGemini').mockResolvedValue({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      spokenText: 'আজ মোট বিক্রি ১৪৩০ টাকা।',
      model: 'gemini-3.8-flash-lite-tts',
    });
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock)
    );
    prismaMock.user.findFirst.mockResolvedValue({
      id: userId,
      shopId,
      role: 'owner',
      tokenVersion: 0,
    });
    prismaMock.shop.findFirst.mockResolvedValue({
      id: shopId,
      name: 'মা-বাবা এন্টারপ্রাইজ',
      settings: { voiceAssistantEnabled: true },
    });
    prismaMock.expenseCategory.findMany.mockResolvedValue([
      { id: catId, shopId, name: 'চা-নাস্তা ও আপ্যায়ন', deletedAt: null },
    ]);
    prismaMock.expense.groupBy.mockResolvedValue([]);
    prismaMock.customer.count.mockResolvedValue(1);
    prismaMock.customer.findMany.mockResolvedValue([
      {
        id: custId,
        shopId,
        name: 'হাজী আব্দুল বারেক',
        phone: '01711111111',
        address: 'চকবাজার',
        notes: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        deletedAt: null,
      },
    ]);
    prismaMock.supplier.count.mockResolvedValue(1);
    prismaMock.supplier.findMany.mockResolvedValue([
      {
        id: supId,
        shopId,
        name: 'আশরাফুল আলম',
        companyName: 'আলম ট্রেডার্স',
        phone: '01811111111',
        address: 'মৌলভীবাজার',
        notes: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        deletedAt: null,
      },
    ]);
    prismaMock.product.findMany.mockResolvedValue([]);
    prismaMock.ledgerEntry.groupBy.mockResolvedValue([]);
    prismaMock.sale.groupBy.mockResolvedValue([]);
    prismaMock.sale.findMany.mockResolvedValue([]);
    prismaMock.sale.count.mockResolvedValue(0);
    prismaMock.purchase.groupBy.mockResolvedValue([]);
    prismaMock.purchase.findMany.mockResolvedValue([]);
    prismaMock.purchase.aggregate.mockResolvedValue({
      _sum: { grandTotalPaisa: 0, paidPaisa: 0 },
      _count: { _all: 0 },
    });
    prismaMock.expense.findMany.mockResolvedValue([]);
    prismaMock.cashbookEntry.groupBy.mockResolvedValue([]);
    prismaMock.cashbookEntry.findMany.mockResolvedValue([]);
    prismaMock.payment.groupBy.mockResolvedValue([]);
    prismaMock.stockMovement.groupBy.mockResolvedValue([]);
  });

  it('distinguishes payment methods and parses Bengali/Banglish intents accurately', () => {
    expect(detectPaymentMethod('বিকাশে ২৫০ টাকা খরচ লিখ')).toBe('bkash');
    expect(detectPaymentMethod('নগদ টাকায় ২৫০ টাকা খরচ লিখ')).toBe('cash');
    expect(detectPaymentMethod('nagad e 500 taka pay')).toBe('nagad');

    const exp = parseVoiceCommandDeterministic(
      'দোকানের চা নাস্তা খরচ ২৫০ টাকা বিকাশে লিখ',
      'bn'
    );
    expect(exp.intent).toBe('create_expense');
    expect(exp.amountPaisa).toBe(25000);
    expect(exp.paymentMethod).toBe('bkash');

    const collect = parseVoiceCommandDeterministic(
      'কাস্টমার বারেক থেকে ৫০০ টাকা বাকি আদায়',
      'bn'
    );
    expect(collect.intent).toBe('collect_due');
    expect(collect.amountPaisa).toBe(50000);
    expect(collect.query).toContain('বারেক');

    const supPay = parseVoiceCommandDeterministic(
      'সাপ্লায়ার আলম ট্রেডার্সকে ১২০০ টাকা পরিশোধ',
      'bn'
    );
    expect(supPay.intent).toBe('pay_supplier');
    expect(supPay.amountPaisa).toBe(120000);

    const topSelling = parseVoiceCommandDeterministic(
      'কোন প্রোডাক্টটা এখন পর্যন্ত বেশি সেল হয়েছে?',
      'bn'
    );
    expect(topSelling.intent).toBe('top_selling_products');
    expect(topSelling.preset).toBe('all');

    const expSummary = parseVoiceCommandDeterministic(
      'এই মাসে কোন খাতে খরচ বেশি?',
      'bn'
    );
    expect(expSummary.intent).toBe('expense_summary');
    expect(expSummary.preset).toBe('month');

    const expiryAlert = parseVoiceCommandDeterministic(
      'কোন পণ্যের মেয়াদ শেষ হচ্ছে?',
      'bn'
    );
    expect(expiryAlert.intent).toBe('expiry_alert');

    const leastSelling = parseVoiceCommandDeterministic(
      'গত মাসে সবচেয়ে কম বিক্রি হওয়া পণ্য কোনগুলো?',
      'bn'
    );
    expect(leastSelling.intent).toBe('least_selling_products');
    expect(leastSelling.startDate).toBeTruthy();
    expect(leastSelling.endDate).toBeTruthy();

    const cashSummary = parseVoiceCommandDeterministic(
      'দোকানের বিকাশ ও ক্যাশ ব্যালেন্স কত?',
      'bn'
    );
    expect(cashSummary.intent).toBe('cashbook_summary');

    const periodCmp = parseVoiceCommandDeterministic(
      'গত মাসের সাথে এই মাসের বিক্রির তুলনা দেখাও',
      'bn'
    );
    expect(periodCmp.intent).toBe('period_comparison');
  });

  it('sanitizes codec mimeType and data URL prefixes in interpretVoiceSchema', () => {
    const parsed = interpretVoiceSchema.parse({
      audioBase64: 'data:audio/webm;codecs=opus;base64,SGVsbG8=',
      mimeType: 'audio/webm;codecs=opus',
      locale: 'bn',
    });
    expect(parsed.mimeType).toBe('audio/webm');
    expect(parsed.audioBase64).toBe('SGVsbG8=');

    expect(() =>
      interpretVoiceSchema.parse({ mimeType: 'audio/webm', locale: 'bn' })
    ).toThrow();
  });

  it('returns capabilities and blocks disabled shop setting with 403', async () => {
    const token = signToken({ userId, shopId, role: 'owner' });

    const capRes = await request(app)
      .get('/api/v1/voice/capabilities')
      .set('Authorization', `Bearer ${token}`);
    expect(capRes.status).toBe(200);
    expect(capRes.body.data.voiceAssistantEnabled).toBe(true);

    prismaMock.shop.findFirst.mockResolvedValueOnce({
      id: shopId,
      name: 'মা-বাবা এন্টারপ্রাইজ',
      settings: { voiceAssistantEnabled: false },
    });

    const blockedRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'আজকের বিক্রি কত?', locale: 'bn' });
    expect(blockedRes.status).toBe(403);
  });

  it('enforces RBAC on voice intents and returns confirmation preview + executes', async () => {
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: userId,
      shopId,
      role: 'staff',
      tokenVersion: 0,
    });
    const staffToken = signToken({ userId, shopId, role: 'staff' });
    const staffReportRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ text: 'আজকের বিক্রি ও লাভ কত?', locale: 'bn' });
    expect(staffReportRes.status).toBe(403);

    const ownerToken = signToken({ userId, shopId, role: 'owner' });
    const previewRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'চা নাস্তা ২৫০ টাকা খরচ লিখ', locale: 'bn' });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.intent).toBe('create_expense');
    expect(previewRes.body.data.pendingAction).toMatchObject({
      kind: 'create_expense',
      categoryId: catId,
      amountPaisa: 25000,
    });

    prismaMock.expenseCategory.findFirst.mockResolvedValueOnce({
      id: catId,
      shopId,
      name: 'চা-নাস্তা ও আপ্যায়ন',
      deletedAt: null,
    });
    prismaMock.expense.create.mockResolvedValueOnce({
      id: 'exp-created-1',
      shopId,
      categoryId: catId,
      title: 'চা নাস্তা',
      amountPaisa: 25000,
      paymentMethod: 'cash',
      note: 'ভয়েস',
      spentAt: new Date(),
      category: { id: catId, name: 'চা-নাস্তা ও আপ্যায়ন' },
    });

    const execRes = await request(app)
      .post('/api/v1/voice/execute')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        kind: 'create_expense',
        categoryId: catId,
        title: 'চা নাস্তা',
        amountPaisa: 25000,
        paymentMethod: 'cash',
      });

    expect(execRes.status).toBe(201);
    expect(execRes.body.data).toEqual({
      executed: true,
      kind: 'create_expense',
      entityId: 'exp-created-1',
    });
  });

  it('answers top selling products, expense breakdown, and expiry alerts', async () => {
    const ownerToken = signToken({ userId, shopId, role: 'owner' });

    prismaMock.sale.findMany.mockResolvedValueOnce([
      {
        grandTotalPaisa: 340000,
        paidPaisa: 340000,
        items: [
          {
            productId: 'prod-1',
            productName: 'মিনিকেট চাল (৫০ কেজি)',
            baseQuantity: 40,
            costPricePaisa: 7500,
            netTotalPaisa: 340000,
            product: { baseUnit: 'কেজি' },
          },
        ],
      },
    ]);

    const topRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        text: 'কোন প্রোডাক্টটা এখন পর্যন্ত বেশি সেল হয়েছে?',
        locale: 'bn',
      });

    expect(topRes.status).toBe(200);
    expect(topRes.body.data.intent).toBe('top_selling_products');
    expect(topRes.body.data.replyText).toContain('এখন পর্যন্ত');
    expect(topRes.body.data.replyText).toContain('মিনিকেট চাল');
    expect(topRes.body.data.pendingAction).toBeNull();

    prismaMock.expense.findMany.mockResolvedValueOnce([
      {
        id: 'exp-1',
        shopId,
        categoryId: catId,
        title: 'সকালের নাস্তা',
        amountPaisa: 125000,
        paymentMethod: 'cash',
        spentAt: new Date(),
        category: { id: catId, name: 'চা-নাস্তা ও আপ্যায়ন' },
      },
    ]);

    const expSummaryRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'এই মাসে কোন খাতে খরচ বেশি?', locale: 'bn' });

    expect(expSummaryRes.status).toBe(200);
    expect(expSummaryRes.body.data.intent).toBe('expense_summary');
    expect(expSummaryRes.body.data.replyText).toContain('চা-নাস্তা ও আপ্যায়ন');
    expect(expSummaryRes.body.data.replyText).toContain('১,২৫০.০০');

    prismaMock.sale.findMany.mockResolvedValueOnce([
      {
        grandTotalPaisa: 18000,
        paidPaisa: 18000,
        items: [
          {
            productId: 'prod-slow-1',
            productName: 'রাঁধুনী হলুদ গুঁড়া',
            baseQuantity: 2,
            costPricePaisa: 8000,
            netTotalPaisa: 18000,
            product: { baseUnit: 'প্যাকেট' },
          },
        ],
      },
    ]);
    prismaMock.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'prod-slow-1', name: 'রাঁধুনী হলুদ গুঁড়া', baseUnit: 'প্যাকেট' },
        { id: 'prod-zero-1', name: 'সয়াবিন তেল ৫ লিটার', baseUnit: 'বোতল' },
      ]);

    const leastRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'গত মাসে সবচেয়ে কম বিক্রি হওয়া পণ্য কোনগুলো?', locale: 'bn' });

    expect(leastRes.status).toBe(200);
    expect(leastRes.body.data.intent).toBe('least_selling_products');
    expect(leastRes.body.data.replyText).toContain('সয়াবিন তেল ৫ লিটার');

    prismaMock.cashbookEntry.groupBy
      .mockResolvedValueOnce([
        { paymentMethod: 'cash', entryType: 'CASH_IN', _sum: { amountPaisa: 150000 } },
        { paymentMethod: 'bkash', entryType: 'CASH_IN', _sum: { amountPaisa: 85000 } },
      ])
      .mockResolvedValueOnce([]);
    prismaMock.cashbookEntry.findMany.mockResolvedValueOnce([]);

    const cashRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'দোকানের মোট ক্যাশ ও বিকাশ ব্যালেন্স কত?', locale: 'bn' });

    expect(cashRes.status).toBe(200);
    expect(cashRes.body.data.intent).toBe('cashbook_summary');
    expect(cashRes.body.data.replyText).toContain('২,৩৫০.০০');

    const soonDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    prismaMock.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'prod-exp-1',
          name: 'নাপা এক্সট্রা ট্যাবলেট',
          sku: 'MED-001',
          barcode: null,
          baseUnit: 'পিস',
          packUnit: 'বক্স',
          packConversionFactor: 10,
          minStock: 10,
          trackExpiry: true,
          purchasePricePaisa: 200,
          sellingPricePaisa: 250,
          category: { name: 'ফার্মেসি' },
          brand: null,
        },
      ]);
    prismaMock.stockMovement.groupBy.mockResolvedValueOnce([
      { productId: 'prod-exp-1', _sum: { quantityDelta: 30 } },
    ]);
    prismaMock.stockMovement.findMany.mockResolvedValueOnce([
      {
        productId: 'prod-exp-1',
        expiryDate: soonDate,
        batchNumber: 'BATCH-77',
        quantityDelta: 30,
      },
    ]);

    const expiryRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'কোন পণ্যের মেয়াদ শেষ হচ্ছে?', locale: 'bn' });

    expect(expiryRes.status).toBe(200);
    expect(expiryRes.body.data.intent).toBe('expiry_alert');
    expect(expiryRes.body.data.replyText).toContain('নাপা এক্সট্রা ট্যাবলেট');
    expect(expiryRes.body.data.pendingAction).toBeNull();
  });

  it('executes custom-date multi-tool queries & enforces RBAC inside tool executor', async () => {
    const ownerExecutor = createVoiceToolExecutor({
      shopId,
      actorRole: 'owner',
      locale: 'bn',
      shopData: {
        shopName: 'মা-বাবা এন্টারপ্রাইজ',
        categories: [{ id: catId, name: 'চা-নাস্তা ও আপ্যায়ন' }],
        customers: [],
        suppliers: [],
      },
    });

    prismaMock.sale.findMany.mockResolvedValueOnce([
      {
        grandTotalPaisa: 12000,
        paidPaisa: 12000,
        items: [
          {
            productId: 'p-1',
            productName: 'পোলার আইসক্রিম',
            baseQuantity: 2,
            costPricePaisa: 4000,
            netTotalPaisa: 12000,
            product: { baseUnit: 'পিস' },
          },
        ],
      },
    ]);
    prismaMock.product.findMany.mockResolvedValueOnce([
      { id: 'p-1', name: 'পোলার আইসক্রিম', baseUnit: 'পিস' },
      { id: 'p-2', name: 'প্রাণ লাচ্ছি', baseUnit: 'বোতল' },
    ]);
    prismaMock.expense.findMany.mockResolvedValueOnce([
      {
        id: 'exp-dec',
        title: 'দোকান ভাড়া',
        amountPaisa: 500000,
        paymentMethod: 'bank',
        spentAt: new Date('2026-12-10T06:00:00.000Z'),
        category: { id: catId, name: 'দোকান ভাড়া' },
      },
    ]);

    const [rankingOutcome, expenseOutcome] = await Promise.all([
      ownerExecutor(
        'get_product_sales_ranking',
        {
          order: 'bottom',
          sortBy: 'quantity',
          limit: 3,
          startDate: '2026-12-01',
          endDate: '2026-12-15',
          includeZeroSales: true,
        },
        'custom'
      ),
      ownerExecutor(
        'get_expense_summary',
        {
          startDate: '2026-12-01',
          endDate: '2026-12-15',
        },
        'custom'
      ),
    ]);

    expect(rankingOutcome.intentHint).toBe('least_selling_products');
    expect(rankingOutcome.result.unsoldProductCount).toBe(1);
    expect(expenseOutcome.intentHint).toBe('expense_summary');
    expect(expenseOutcome.result.totalExpenseTaka).toBe('৳ ৫,০০০.০০');

    const staffExecutor = createVoiceToolExecutor({
      shopId,
      actorRole: 'staff',
      locale: 'bn',
      shopData: {
        shopName: 'মা-বাবা এন্টারপ্রাইজ',
        categories: [],
        customers: [],
        suppliers: [],
      },
    });

    await expect(
      staffExecutor('get_sales_and_profit_report', { preset: 'month' }, 'sales')
    ).rejects.toThrow(AppError);
  });

  it('normalizes money for human speech and exposes /api/v1/voice/speak', async () => {
    expect(
      formatTextForHumanSpeech(
        'মোট বিক্রি ৳ ১,৪৩০.০০, ঘাটতি -৳ ৩,৩০৫.৫০ (৫৮.৭৯%), এবং ১২,৮৮৫.০০ টাকা জমা।',
        'bn'
      )
    ).toBe(
      'মোট বিক্রি ১৪৩০ টাকা, ঘাটতি ৩৩০৫ টাকা ৫০ পয়সা (৫৮.৭৯ শতাংশ), এবং ১২৮৮৫ টাকা জমা।'
    );

    const ownerToken = signToken({ userId, shopId, role: 'owner' });

    const previewRes = await request(app)
      .post('/api/v1/voice/interpret')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'চা নাস্তা ২৫০ টাকা খরচ লিখ', locale: 'bn' });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.spokenText).toContain('২৫০ টাকা');
    expect(previewRes.body.data.spokenText).toContain('হ্যাঁ বললে লিখে রাখবো');

    const speakRes = await request(app)
      .post('/api/v1/voice/speak')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ text: 'আজ মোট বিক্রি ৳ ১,৪৩০.০০।', locale: 'bn' });

    expect(speakRes.status).toBe(200);
    expect(speakRes.body.data).toMatchObject({
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav',
      model: 'gemini-3.8-flash-lite-tts',
    });
  });
});
