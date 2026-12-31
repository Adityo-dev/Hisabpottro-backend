import 'dotenv/config';
import {
  PrismaClient,
  type PaymentMethod,
  type UserRole,
} from '@prisma/client';
import { addMinutes, startOfDay, subDays } from 'date-fns';

import { hashSecret } from '../src/common/utils/crypto';
import { convertToBaseUnitQuantity } from '../src/common/utils/calculations/inventory.calculation';
import { derivePaymentStatus } from '../src/common/utils/calculations/payment.calculation';
import {
  calculateInvoiceTotals,
  calculateLineItemNetPaisa,
} from '../src/common/utils/calculations/sales.calculation';

const prisma = new PrismaClient();

const DEMO_SHOP_ONE_ID = '11111111-1111-4111-8111-111111111111';
const DEMO_SHOP_TWO_ID = '22222222-2222-4222-8222-222222222222';

const USER_IDS = {
  owner: '10000000-0000-4000-8000-000000000001',
  manager: '10000000-0000-4000-8000-000000000002',
  cashier: '10000000-0000-4000-8000-000000000003',
  shop2Owner: '20000000-0000-4000-8000-000000000001',
} as const;

function makeUuid(prefix: string, index: number): string {
  return `${prefix}-${String(index).padStart(12, '0')}`;
}

function mustAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Missing seed item ${label} at index ${index}`);
  }
  return item;
}

function toUtcDate(dateOnly: string | null): Date | null {
  return dateOnly ? new Date(`${dateOnly}T00:00:00.000Z`) : null;
}

function calendarSlot(referenceDate: Date, daysAgo: number, hour: number, minute = 0): Date {
  const todayStart = startOfDay(referenceDate);
  if (daysAgo === 0) {
    const target = addMinutes(todayStart, hour * 60 + minute);
    if (target.getTime() <= referenceDate.getTime()) {
      return target;
    }
    const elapsedMinutes = Math.max(
      6,
      Math.floor((referenceDate.getTime() - todayStart.getTime()) / 60_000)
    );
    const fraction = Math.min(0.92, Math.max(0.15, (hour - 8) / 12));
    const clampedMinutes = Math.max(
      1,
      Math.min(elapsedMinutes - 1, Math.round(elapsedMinutes * fraction))
    );
    return addMinutes(todayStart, clampedMinutes);
  }
  return addMinutes(subDays(todayStart, daysAgo), hour * 60 + minute);
}

async function connectWithRetry(maxAttempts = 4): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        `[HisabPottro Seed] Waiting for Neon DB wakeup (attempt ${attempt}/${maxAttempts})...`
      );
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

async function main(): Promise<void> {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_DEMO_SEED !== 'true'
  ) {
    throw new Error(
      'Demo seed is blocked in production unless ALLOW_DEMO_SEED=true is set explicitly'
    );
  }

  await connectWithRetry();

  const now = new Date();
  const demoPassword = process.env.SEED_DEMO_PASSWORD ?? 'Hisab@1234';
  const demoPin = process.env.SEED_DEMO_PIN ?? '1234';
  const [passwordHash, pinHash] = await Promise.all([
    hashSecret(demoPassword),
    hashSecret(demoPin),
  ]);

  await prisma.shop.upsert({
    where: { id: DEMO_SHOP_ONE_ID },
    update: {},
    create: {
      id: DEMO_SHOP_ONE_ID,
      name: 'মা-বাবা এন্টারপ্রাইজ',
      businessType: 'মুদি ও ডিপার্টমেন্টাল স্টোর',
      phone: '01711112233',
      address: 'নিউ মার্কেট, ময়মনসিংহ',
      currencyCode: 'BDT',
    },
  });

  await prisma.shop.upsert({
    where: { id: DEMO_SHOP_TWO_ID },
    update: {},
    create: {
      id: DEMO_SHOP_TWO_ID,
      name: 'করিম কসমেটিকস ও ভ্যারাইটিজ',
      businessType: 'কসমেটিকস ও জেনারেল স্টোর',
      phone: '01811223344',
      address: 'গাঙ্গিনাপাড়, ময়মনসিংহ',
      currencyCode: 'BDT',
    },
  });

  for (const shopId of [DEMO_SHOP_ONE_ID, DEMO_SHOP_TWO_ID]) {
    await prisma.shopSettings.upsert({
      where: { shopId },
      update: {},
      create: {
        shopId,
        allowNegativeStock: false,
        defaultTaxPercent: 0,
        roundToTaka: false,
        receiptWidthMm: shopId === DEMO_SHOP_ONE_ID ? 58 : 80,
        voiceAssistantEnabled: true,
        appLocale: 'bn',
        receiptLocale: 'bn',
      },
    });
  }

  const seedUsers: ReadonlyArray<{
    id: string;
    shopId: string;
    fullName: string;
    phone: string;
    role: UserRole;
  }> = [
    {
      id: USER_IDS.owner,
      shopId: DEMO_SHOP_ONE_ID,
      fullName: 'মোঃ করিম উদ্দিন',
      phone: '01711112233',
      role: 'owner',
    },
    {
      id: USER_IDS.manager,
      shopId: DEMO_SHOP_ONE_ID,
      fullName: 'সালমা খাতুন',
      phone: '01711223355',
      role: 'manager',
    },
    {
      id: USER_IDS.cashier,
      shopId: DEMO_SHOP_ONE_ID,
      fullName: 'রাফি আহমেদ',
      phone: '01711334466',
      role: 'cashier',
    },
    {
      id: USER_IDS.shop2Owner,
      shopId: DEMO_SHOP_TWO_ID,
      fullName: 'আবুল কালাম',
      phone: '01811223344',
      role: 'owner',
    },
  ];

  for (const user of seedUsers) {
    await prisma.user.upsert({
      where: { id: user.id },
      update: {},
      create: {
        ...user,
        passwordHash,
        pinHash,
        isActive: true,
      },
    });
  }

  const categories = [
    { id: makeUuid('30000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, name: 'চাল, ডাল ও আটা', sortOrder: 1 },
    { id: makeUuid('30000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, name: 'ভোজ্যতেল ও মসলা', sortOrder: 2 },
    { id: makeUuid('30000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, name: 'দুগ্ধ ও পানীয়', sortOrder: 3 },
    { id: makeUuid('30000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, name: 'সাবান ও পরিষ্কারক', sortOrder: 4 },
    { id: makeUuid('30000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, name: 'কসমেটিকস ও স্কিনকেয়ার', sortOrder: 5 },
    { id: makeUuid('30000000-0000-4000-8000', 6), shopId: DEMO_SHOP_ONE_ID, name: 'পোশাক ও ফ্যাশন', sortOrder: 6 },
    { id: makeUuid('30000000-0000-4000-8000', 7), shopId: DEMO_SHOP_ONE_ID, name: 'ইলেকট্রনিক্স ও লাইটিং', sortOrder: 7 },
    { id: makeUuid('30000000-0000-4000-8000', 8), shopId: DEMO_SHOP_ONE_ID, name: 'হার্ডওয়্যার ও গৃহস্থালি', sortOrder: 8 },
    { id: makeUuid('30000000-0000-4000-8000', 9), shopId: DEMO_SHOP_ONE_ID, name: 'ফার্মেসি ও হেলথ কেয়ার', sortOrder: 9 },
    { id: makeUuid('30000000-0000-4000-8000', 10), shopId: DEMO_SHOP_TWO_ID, name: 'কসমেটিকস ও পার্সোনাল কেয়ার', sortOrder: 1 },
  ] as const;

  for (const cat of categories) {
    await prisma.category.upsert({
      where: { id: cat.id },
      update: {},
      create: cat,
    });
  }

  const brands = [
    { id: makeUuid('40000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, name: 'প্রাণ (PRAN)' },
    { id: makeUuid('40000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, name: 'ফ্রেশ (Fresh)' },
    { id: makeUuid('40000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, name: 'এসিআই (ACI)' },
    { id: makeUuid('40000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, name: 'ইউনিলিভার (Unilever)' },
    { id: makeUuid('40000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, name: 'স্কয়ার (Square)' },
    { id: makeUuid('40000000-0000-4000-8000', 6), shopId: DEMO_SHOP_ONE_ID, name: 'আরএফএল (RFL)' },
    { id: makeUuid('40000000-0000-4000-8000', 7), shopId: DEMO_SHOP_ONE_ID, name: 'ওয়ালটন (Walton)' },
    { id: makeUuid('40000000-0000-4000-8000', 8), shopId: DEMO_SHOP_ONE_ID, name: 'আড়ং (Aarong)' },
    { id: makeUuid('40000000-0000-4000-8000', 9), shopId: DEMO_SHOP_ONE_ID, name: 'বসুন্ধরা (Bashundhara)' },
    { id: makeUuid('40000000-0000-4000-8000', 10), shopId: DEMO_SHOP_TWO_ID, name: 'মেরিল (Meril)' },
  ] as const;

  for (const brand of brands) {
    await prisma.brand.upsert({
      where: { id: brand.id },
      update: {},
      create: brand,
    });
  }

  const c = (idx: number) => mustAt(categories, idx - 1, 'category').id;
  const b = (idx: number) => mustAt(brands, idx - 1, 'brand').id;

  const products = [
    { id: makeUuid('50000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, categoryId: c(1), brandId: b(1), name: 'মিনিকেট চাল (৫ কেজি)', sku: 'GRC-001', barcode: '890100100001', baseUnit: 'বস্তা', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 34500, sellingPricePaisa: 38000, wholesalePricePaisa: 36500, minStock: 10, trackExpiry: false, initialStock: 42, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, categoryId: c(1), brandId: b(2), name: 'ফ্রেশ আটা (২ কেজি)', sku: 'GRC-002', barcode: '890100100002', baseUnit: 'প্যাকেট', packUnit: 'কার্টন', packConversionFactor: 10, purchasePricePaisa: 10200, sellingPricePaisa: 11500, wholesalePricePaisa: 10800, minStock: 15, trackExpiry: true, initialStock: 38, batchNumber: 'FR-2611', expiryDate: '2027-06-30' },
    { id: makeUuid('50000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, categoryId: c(1), brandId: b(1), name: 'প্রাণ মসুর ডাল (১ কেজি)', sku: 'GRC-003', barcode: '890100100003', baseUnit: 'প্যাকেট', packUnit: 'বস্তা', packConversionFactor: 25, purchasePricePaisa: 12800, sellingPricePaisa: 14500, wholesalePricePaisa: 13600, minStock: 12, trackExpiry: true, initialStock: 28, batchNumber: 'PR-2612', expiryDate: '2027-08-15' },
    { id: makeUuid('50000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, categoryId: c(2), brandId: b(2), name: 'ফ্রেশ সয়াবিন তেল (৫ লিটার)', sku: 'OIL-004', barcode: '890100100004', baseUnit: 'বোতল', packUnit: 'কার্টন', packConversionFactor: 4, purchasePricePaisa: 79000, sellingPricePaisa: 84000, wholesalePricePaisa: 81500, minStock: 8, trackExpiry: true, initialStock: 22, batchNumber: 'SO-2610', expiryDate: '2027-09-20' },
    { id: makeUuid('50000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, categoryId: c(2), brandId: b(3), name: 'এসিআই পিওর লবণ (১ কেজি)', sku: 'OIL-005', barcode: '890100100005', baseUnit: 'প্যাকেট', packUnit: 'বস্তা', packConversionFactor: 25, purchasePricePaisa: 3400, sellingPricePaisa: 4000, wholesalePricePaisa: 3700, minStock: 20, trackExpiry: false, initialStock: 65, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 6), shopId: DEMO_SHOP_ONE_ID, categoryId: c(2), brandId: b(5), name: 'রাঁধুনী হলুদ গুঁড়া (২০০ গ্রাম)', sku: 'SPC-006', barcode: '890100100006', baseUnit: 'প্যাকেট', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 7800, sellingPricePaisa: 9000, wholesalePricePaisa: 8400, minStock: 10, trackExpiry: true, initialStock: 30, batchNumber: 'RD-2612', expiryDate: '2027-05-10' },
    { id: makeUuid('50000000-0000-4000-8000', 7), shopId: DEMO_SHOP_ONE_ID, categoryId: c(3), brandId: b(2), name: 'ফ্রেশ ফুল ক্রিম মিল্ক (১ লিটার)', sku: 'BEV-007', barcode: '890100100007', baseUnit: 'প্যাক', packUnit: 'কার্টন', packConversionFactor: 12, purchasePricePaisa: 9200, sellingPricePaisa: 10500, wholesalePricePaisa: 9800, minStock: 15, trackExpiry: true, initialStock: 9, batchNumber: 'MK-2612', expiryDate: '2027-03-15' },
    { id: makeUuid('50000000-0000-4000-8000', 8), shopId: DEMO_SHOP_ONE_ID, categoryId: c(3), brandId: b(1), name: 'ইস্পাহানি মির্জাপুর চা (৪০০ গ্রাম)', sku: 'BEV-008', barcode: '890100100008', baseUnit: 'প্যাকেট', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 18500, sellingPricePaisa: 21000, wholesalePricePaisa: 19800, minStock: 10, trackExpiry: true, initialStock: 26, batchNumber: 'IS-2611', expiryDate: '2027-11-30' },
    { id: makeUuid('50000000-0000-4000-8000', 9), shopId: DEMO_SHOP_ONE_ID, categoryId: c(3), brandId: b(2), name: 'ফ্রেশ রিফাইন্ড চিনি (১ কেজি)', sku: 'GRC-009', barcode: '890100100009', baseUnit: 'প্যাকেট', packUnit: 'বস্তা', packConversionFactor: 50, purchasePricePaisa: 11800, sellingPricePaisa: 13000, wholesalePricePaisa: 12400, minStock: 20, trackExpiry: false, initialStock: 44, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 10), shopId: DEMO_SHOP_ONE_ID, categoryId: c(4), brandId: b(4), name: 'লাক্স সাবান (১০০ গ্রাম)', sku: 'CLN-010', barcode: '890100100010', baseUnit: 'পিস', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 4600, sellingPricePaisa: 5500, wholesalePricePaisa: 5000, minStock: 24, trackExpiry: true, initialStock: 56, batchNumber: 'LX-2610', expiryDate: '2028-01-20' },
    { id: makeUuid('50000000-0000-4000-8000', 11), shopId: DEMO_SHOP_ONE_ID, categoryId: c(4), brandId: b(4), name: 'হুইল ওয়াশিং পাউডার (৫০০ গ্রাম)', sku: 'CLN-011', barcode: '890100100011', baseUnit: 'প্যাকেট', packUnit: 'কার্টন', packConversionFactor: 20, purchasePricePaisa: 6200, sellingPricePaisa: 7500, wholesalePricePaisa: 6800, minStock: 15, trackExpiry: false, initialStock: 34, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 12), shopId: DEMO_SHOP_ONE_ID, categoryId: c(4), brandId: b(4), name: 'ডেটল লিকুইড হ্যান্ডওয়াশ (২০০ মিলি)', sku: 'CLN-012', barcode: '890100100012', baseUnit: 'বোতল', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 10500, sellingPricePaisa: 12500, wholesalePricePaisa: 11500, minStock: 10, trackExpiry: true, initialStock: 6, batchNumber: 'DT-2612', expiryDate: '2028-02-10' },
    { id: makeUuid('50000000-0000-4000-8000', 13), shopId: DEMO_SHOP_ONE_ID, categoryId: c(5), brandId: b(4), name: 'সানসিল্ক শ্যাম্পু (১৮০ মিলি)', sku: 'COS-013', barcode: '890100100013', baseUnit: 'বোতল', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 17500, sellingPricePaisa: 21000, wholesalePricePaisa: 19200, minStock: 8, trackExpiry: true, initialStock: 24, batchNumber: 'SS-2611', expiryDate: '2028-04-01' },
    { id: makeUuid('50000000-0000-4000-8000', 14), shopId: DEMO_SHOP_ONE_ID, categoryId: c(5), brandId: b(4), name: 'পন্ডস ফেস ওয়াশ (১০০ গ্রাম)', sku: 'COS-014', barcode: '890100100014', baseUnit: 'টিউব', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 21500, sellingPricePaisa: 25500, wholesalePricePaisa: 23500, minStock: 8, trackExpiry: true, initialStock: 18, batchNumber: 'PF-2611', expiryDate: '2028-03-15' },
    { id: makeUuid('50000000-0000-4000-8000', 15), shopId: DEMO_SHOP_ONE_ID, categoryId: c(5), brandId: b(5), name: 'মেরিল পেট্রোলিয়াম জেলি (৫০ গ্রাম)', sku: 'COS-015', barcode: '890100100015', baseUnit: 'জার', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 5200, sellingPricePaisa: 6500, wholesalePricePaisa: 5800, minStock: 12, trackExpiry: true, initialStock: 40, batchNumber: 'MR-2612', expiryDate: '2028-10-01' },
    { id: makeUuid('50000000-0000-4000-8000', 16), shopId: DEMO_SHOP_ONE_ID, categoryId: c(5), brandId: b(4), name: 'প্যারাসুট নারিকেল তেল (২০০ মিলি)', sku: 'COS-016', barcode: '890100100016', baseUnit: 'বোতল', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 11200, sellingPricePaisa: 13500, wholesalePricePaisa: 12400, minStock: 10, trackExpiry: true, initialStock: 21, batchNumber: 'PC-2611', expiryDate: '2028-06-20' },
    { id: makeUuid('50000000-0000-4000-8000', 17), shopId: DEMO_SHOP_ONE_ID, categoryId: c(5), brandId: b(4), name: 'ডাভ ময়েশ্চারাইজিং সাবান (১০০ গ্রাম)', sku: 'COS-017', barcode: '890100100017', baseUnit: 'পিস', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 9500, sellingPricePaisa: 11500, wholesalePricePaisa: 10500, minStock: 10, trackExpiry: true, initialStock: 0, batchNumber: 'DV-2610', expiryDate: '2028-01-01' },
    { id: makeUuid('50000000-0000-4000-8000', 18), shopId: DEMO_SHOP_ONE_ID, categoryId: c(6), brandId: b(8), name: 'কটন শার্ট (রেগুলার ফিট)', sku: 'CLT-018', barcode: '890100100018', baseUnit: 'পিস', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 62000, sellingPricePaisa: 85000, wholesalePricePaisa: 74000, minStock: 6, trackExpiry: false, initialStock: 18, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 19), shopId: DEMO_SHOP_ONE_ID, categoryId: c(6), brandId: b(8), name: 'সাদা কটন পাঞ্জাবি', sku: 'CLT-019', barcode: '890100100019', baseUnit: 'পিস', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 88000, sellingPricePaisa: 118000, wholesalePricePaisa: 102000, minStock: 5, trackExpiry: false, initialStock: 12, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 20), shopId: DEMO_SHOP_ONE_ID, categoryId: c(7), brandId: b(7), name: 'ওয়ালটন এলইডি বাল্ব (১২ ওয়াট)', sku: 'ELC-020', barcode: '890100100020', baseUnit: 'পিস', packUnit: 'বক্স', packConversionFactor: 10, purchasePricePaisa: 13500, sellingPricePaisa: 17500, wholesalePricePaisa: 15500, minStock: 15, trackExpiry: false, initialStock: 45, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 21), shopId: DEMO_SHOP_ONE_ID, categoryId: c(7), brandId: b(7), name: 'মোবাইল ফাস্ট চার্জার (২০ ওয়াট)', sku: 'ELC-021', barcode: '890100100021', baseUnit: 'পিস', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 34000, sellingPricePaisa: 48000, wholesalePricePaisa: 41000, minStock: 8, trackExpiry: false, initialStock: 16, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 22), shopId: DEMO_SHOP_ONE_ID, categoryId: c(7), brandId: b(7), name: 'মাল্টিপ্লাগ এক্সটেনশন বোর্ড (৪ পোর্ট)', sku: 'ELC-022', barcode: '890100100022', baseUnit: 'পিস', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 26000, sellingPricePaisa: 35000, wholesalePricePaisa: 30500, minStock: 6, trackExpiry: false, initialStock: 14, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 23), shopId: DEMO_SHOP_ONE_ID, categoryId: c(8), brandId: b(6), name: 'আরএফএল প্লাস্টিক বালতি (২০ লিটার)', sku: 'HRD-023', barcode: '890100100023', baseUnit: 'পিস', packUnit: null, packConversionFactor: 1, purchasePricePaisa: 23000, sellingPricePaisa: 29500, wholesalePricePaisa: 26500, minStock: 5, trackExpiry: false, initialStock: 11, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 24), shopId: DEMO_SHOP_ONE_ID, categoryId: c(8), brandId: b(6), name: 'সিলিকন ওয়েদারপ্রুফ তালা (৫০ মিমি)', sku: 'HRD-024', barcode: '890100100024', baseUnit: 'পিস', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 16500, sellingPricePaisa: 22000, wholesalePricePaisa: 19000, minStock: 8, trackExpiry: false, initialStock: 19, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 25), shopId: DEMO_SHOP_ONE_ID, categoryId: c(8), brandId: b(9), name: 'বসুন্ধরা ফেসিয়াল টিস্যু বক্স', sku: 'HSE-025', barcode: '890100100025', baseUnit: 'বক্স', packUnit: 'কার্টন', packConversionFactor: 24, purchasePricePaisa: 5200, sellingPricePaisa: 6500, wholesalePricePaisa: 5800, minStock: 12, trackExpiry: false, initialStock: 36, batchNumber: null, expiryDate: null },
    { id: makeUuid('50000000-0000-4000-8000', 26), shopId: DEMO_SHOP_ONE_ID, categoryId: c(9), brandId: b(5), name: 'নাপা ৫০০ মি.গ্রা. প্যারাসিটামল (স্ট্রিপ)', sku: 'PHM-026', barcode: '890100100026', baseUnit: 'পাতা', packUnit: 'বক্স', packConversionFactor: 50, purchasePricePaisa: 1000, sellingPricePaisa: 1200, wholesalePricePaisa: 1100, minStock: 25, trackExpiry: true, initialStock: 110, batchNumber: 'NP-2609', expiryDate: '2027-12-31' },
    { id: makeUuid('50000000-0000-4000-8000', 27), shopId: DEMO_SHOP_ONE_ID, categoryId: c(9), brandId: b(5), name: 'অরস্যালাইন-এন (১ পিস)', sku: 'PHM-027', barcode: '890100100027', baseUnit: 'পিস', packUnit: 'বক্স', packConversionFactor: 20, purchasePricePaisa: 500, sellingPricePaisa: 600, wholesalePricePaisa: 550, minStock: 30, trackExpiry: true, initialStock: 85, batchNumber: 'OR-2611', expiryDate: '2027-10-15' },
    { id: makeUuid('50000000-0000-4000-8000', 28), shopId: DEMO_SHOP_TWO_ID, categoryId: c(10), brandId: b(10), name: 'মেরিল বেবি লোশন (২০০ মিলি)', sku: 'SH2-028', barcode: '890100100028', baseUnit: 'বোতল', packUnit: 'ডজন', packConversionFactor: 12, purchasePricePaisa: 19500, sellingPricePaisa: 24000, wholesalePricePaisa: 21500, minStock: 8, trackExpiry: true, initialStock: 25, batchNumber: 'MB-2612', expiryDate: '2028-05-01' },
  ] as const;

  for (const item of products) {
    await prisma.product.upsert({
      where: { id: item.id },
      update: {},
      create: {
        id: item.id,
        shopId: item.shopId,
        categoryId: item.categoryId,
        brandId: item.brandId,
        name: item.name,
        sku: item.sku,
        barcode: item.barcode,
        baseUnit: item.baseUnit,
        packUnit: item.packUnit,
        packConversionFactor: item.packConversionFactor,
        purchasePricePaisa: item.purchasePricePaisa,
        sellingPricePaisa: item.sellingPricePaisa,
        wholesalePricePaisa: item.wholesalePricePaisa,
        minStock: item.minStock,
        trackExpiry: item.trackExpiry,
        status: 'active',
      },
    });
  }

  const variants = [
    { id: makeUuid('51000000-0000-4000-8000', 1), productId: mustAt(products, 17, 'product').id, name: 'নেভি ব্লু · L', sku: 'CLT-018-NV-L', barcode: '8901001000181', size: 'L', color: 'নেভি ব্লু', weight: null, packaging: 'বক্স', purchasePricePaisa: 62000, sellingPricePaisa: 85000, wholesalePricePaisa: 74000 },
    { id: makeUuid('51000000-0000-4000-8000', 2), productId: mustAt(products, 17, 'product').id, name: 'অফ-হোয়াইট · M', sku: 'CLT-018-WH-M', barcode: '8901001000182', size: 'M', color: 'অফ-হোয়াইট', weight: null, packaging: 'বক্স', purchasePricePaisa: 62000, sellingPricePaisa: 85000, wholesalePricePaisa: 74000 },
    { id: makeUuid('51000000-0000-4000-8000', 3), productId: mustAt(products, 9, 'product').id, name: 'সফট টাচ · ১০০ গ্রাম', sku: 'CLN-010-100', barcode: '8901001000101', size: null, color: 'সাদা', weight: '১০০ গ্রাম', packaging: 'প্যাক', purchasePricePaisa: 4600, sellingPricePaisa: 5500, wholesalePricePaisa: 5000 },
  ] as const;

  for (const variant of variants) {
    await prisma.productVariant.upsert({
      where: { id: variant.id },
      update: {},
      create: variant,
    });
  }

  const customers = [
    { id: makeUuid('70000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, name: 'হাজী আব্দুল বারেক', phone: '01722334455', address: 'চরপাড়া মোড়, ময়মনসিংহ', notes: 'নিয়মিত মাসিক বাকি ক্রেতা' },
    { id: makeUuid('70000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, name: 'রহিমা খাতুন', phone: '01822334455', address: 'বাউন্ডারি রোড, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, name: 'মোঃ সাইফুল ইসলাম', phone: '01712345601', address: 'গাঙ্গিনাপাড়, ময়মনসিংহ', notes: 'পাইকারি ক্রেতা' },
    { id: makeUuid('70000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, name: 'তানভীর আহমেদ', phone: '01612345604', address: 'টাউন হল মোড়, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, name: 'মিসেস সালমা বেগম', phone: '01712345605', address: 'কাশর মোড়, ময়মনসিংহ', notes: 'কসমেটিকস ক্রেতা' },
    { id: makeUuid('70000000-0000-4000-8000', 6), shopId: DEMO_SHOP_ONE_ID, name: 'কামাল হোসেন', phone: '01812345606', address: 'কেওয়াটখালী, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 7), shopId: DEMO_SHOP_ONE_ID, name: 'ফারহানা ইয়াসমিন', phone: '01512345607', address: 'মাসকান্দা, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 8), shopId: DEMO_SHOP_ONE_ID, name: 'রফিকুল ইসলাম', phone: '01712345608', address: 'পাটগুদাম ব্রিজ মোড়, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 9), shopId: DEMO_SHOP_ONE_ID, name: 'জাকিরুল হক', phone: '01912345609', address: 'আকুয়া, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 10), shopId: DEMO_SHOP_ONE_ID, name: 'তাসলিমা খাতুন', phone: '01712345610', address: 'নিউ মার্কেট এলাকা, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 11), shopId: DEMO_SHOP_TWO_ID, name: 'শায়লা পারভীন', phone: '01819345611', address: 'গাঙ্গিনাপাড়, ময়মনসিংহ', notes: null },
    { id: makeUuid('70000000-0000-4000-8000', 12), shopId: DEMO_SHOP_TWO_ID, name: 'নাঈম চৌধুরী', phone: '01719345612', address: 'চড়পাড়া, ময়মনসিংহ', notes: null },
  ] as const;

  for (const cust of customers) {
    await prisma.customer.upsert({
      where: { id: cust.id },
      update: {},
      create: cust,
    });
  }

  const suppliers = [
    { id: makeUuid('80000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, name: 'আশরাফুল আলম', companyName: 'মেঘনা গ্রুপ ডিস্ট্রিবিউশন', phone: '01911223344', address: 'শ্যামপুর, ঢাকা', notes: 'চাল ও তেল সাপ্লায়ার' },
    { id: makeUuid('80000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, name: 'সাইফুল ইসলাম', companyName: 'স্কয়ার টয়লেট্রিজ ডিলার', phone: '01611223344', address: 'পাটগুদাম, ময়মনসিংহ', notes: 'ইউনিলিভার ও স্কয়ার আইটেম' },
    { id: makeUuid('80000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, name: 'ঢাকা ইলেকট্রিক সাপ্লাই', companyName: 'ঢাকা ইলেকট্রনিক্স কর্পোরেশন', phone: '01911880003', address: 'নবাবপুর রোড, ঢাকা', notes: 'লাইটিং ও চার্জার' },
    { id: makeUuid('80000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, name: 'ইসলামপুর বস্ত্রালয়', companyName: 'ইসলামপুর গার্মেন্ট সাপ্লাই', phone: '01711880004', address: 'ইসলামপুর, ঢাকা', notes: 'শার্ট ও পাঞ্জাবি' },
    { id: makeUuid('80000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, name: 'মেডিকেয়ার ডিস্ট্রিবিউটরস', companyName: 'মেডিকেয়ার ট্রেড', phone: '01611880005', address: 'মিটফোর্ড রোড, ঢাকা', notes: 'ওটিসি আইটেম' },
    { id: makeUuid('80000000-0000-4000-8000', 6), shopId: DEMO_SHOP_ONE_ID, name: 'বেঙ্গল প্লাস্টিক এজেন্সি', companyName: 'বেঙ্গল হোমওয়্যার', phone: '01711880006', address: 'ইমামগঞ্জ, ঢাকা', notes: 'আরএফএল ও হার্ডওয়্যার' },
    { id: makeUuid('80000000-0000-4000-8000', 7), shopId: DEMO_SHOP_TWO_ID, name: 'কর্ণফুলী কসমেটিকস', companyName: 'কর্ণফুলী ট্রেডার্স', phone: '01819880007', address: 'চকবাজার, ঢাকা', notes: null },
    { id: makeUuid('80000000-0000-4000-8000', 8), shopId: DEMO_SHOP_TWO_ID, name: 'ময়মনসিংহ জেনারেল সাপ্লাই', companyName: 'ব্রহ্মপুত্র ডিস্ট্রিবিউটর', phone: '01719880008', address: 'বড় বাজার, ময়মনসিংহ', notes: null },
  ] as const;

  for (const sup of suppliers) {
    await prisma.supplier.upsert({
      where: { id: sup.id },
      update: {},
      create: sup,
    });
  }

  const expenseCategories = [
    { id: makeUuid('90000000-0000-4000-8000', 1), shopId: DEMO_SHOP_ONE_ID, name: 'দোকান ভাড়া' },
    { id: makeUuid('90000000-0000-4000-8000', 2), shopId: DEMO_SHOP_ONE_ID, name: 'বিদ্যুৎ ও গ্যাস বিল' },
    { id: makeUuid('90000000-0000-4000-8000', 3), shopId: DEMO_SHOP_ONE_ID, name: 'কর্মচারী বেতন' },
    { id: makeUuid('90000000-0000-4000-8000', 4), shopId: DEMO_SHOP_ONE_ID, name: 'পরিবহন ও কুলি' },
    { id: makeUuid('90000000-0000-4000-8000', 5), shopId: DEMO_SHOP_ONE_ID, name: 'নাস্তা ও আপ্যায়ন' },
    { id: makeUuid('90000000-0000-4000-8000', 6), shopId: DEMO_SHOP_TWO_ID, name: 'দোকান পরিচালনা খরচ' },
  ] as const;

  for (const expCat of expenseCategories) {
    await prisma.expenseCategory.upsert({
      where: { id: expCat.id },
      update: {},
      create: expCat,
    });
  }

  const existingPurchases = await prisma.purchase.count();
  if (existingPurchases > 0) {
    console.warn('[HisabPottro Seed] Transactional data already exists; master data synced idempotently.');
    return;
  }

  const openingDate = subDays(now, 25);
  await prisma.cashbookEntry.createMany({
    data: [
      {
        id: makeUuid('c1000000-0000-4000-8000', 1),
        shopId: DEMO_SHOP_ONE_ID,
        entryType: 'OPENING',
        paymentMethod: 'cash',
        amountPaisa: 8500000,
        categoryLabel: 'প্রারম্ভিক ক্যাশ স্থিতি',
        note: 'মাসের শুরুতে ক্যাশবক্সের জমা',
        entryAt: openingDate,
        recordedBy: USER_IDS.owner,
      },
      {
        id: makeUuid('c1000000-0000-4000-8000', 2),
        shopId: DEMO_SHOP_ONE_ID,
        entryType: 'OPENING',
        paymentMethod: 'bkash',
        amountPaisa: 2400000,
        categoryLabel: 'প্রারম্ভিক বিকাশ স্থিতি',
        note: 'দোকানের মার্চেন্ট বিকাশ ব্যালেন্স',
        entryAt: openingDate,
        recordedBy: USER_IDS.owner,
      },
      {
        id: makeUuid('c1000000-0000-4000-8000', 3),
        shopId: DEMO_SHOP_ONE_ID,
        entryType: 'OPENING',
        paymentMethod: 'nagad',
        amountPaisa: 1200000,
        categoryLabel: 'প্রারম্ভিক নগদ অ্যাপ স্থিতি',
        note: 'দোকানের মার্চেন্ট নগদ ব্যালেন্স',
        entryAt: openingDate,
        recordedBy: USER_IDS.owner,
      },
      {
        id: makeUuid('c1000000-0000-4000-8000', 4),
        shopId: DEMO_SHOP_ONE_ID,
        entryType: 'OPENING',
        paymentMethod: 'bank',
        amountPaisa: 6500000,
        categoryLabel: 'প্রারম্ভিক ব্যাংক ব্যালেন্স',
        note: 'ব্যবসায়িক ব্যাংক অ্যাকাউন্ট জের',
        entryAt: openingDate,
        recordedBy: USER_IDS.owner,
      },
      {
        id: makeUuid('c1000000-0000-4000-8000', 5),
        shopId: DEMO_SHOP_TWO_ID,
        entryType: 'OPENING',
        paymentMethod: 'cash',
        amountPaisa: 3200000,
        categoryLabel: 'প্রারম্ভিক ক্যাশ স্থিতি',
        note: 'দৈনিক ক্যাশবাক্স শুরু',
        entryAt: openingDate,
        recordedBy: USER_IDS.shop2Owner,
      },
    ],
    skipDuplicates: true,
  });

  // Customer opening balance for Customer 1
  await prisma.ledgerEntry.create({
    data: {
      id: makeUuid('b1000000-0000-4000-8000', 999),
      shopId: DEMO_SHOP_ONE_ID,
      partyType: 'customer',
      partyId: mustAt(customers, 0, 'customer').id,
      entryType: 'OPENING_BALANCE',
      debitPaisa: 250000,
      creditPaisa: 0,
      referenceType: 'opening_balance',
      referenceId: mustAt(customers, 0, 'customer').id,
      note: 'পূর্ববর্তী মাসের বাকি জের',
      entryDate: openingDate,
    },
  });

  let cbSeq = 6;
  let mvSeq = 1;
  let paySeq = 1;
  let ledSeq = 1;
  let purItemSeq = 1;
  let saleItemSeq = 1;
  let auditSeq = 1;

  const purchaseGroups: ReadonlyArray<{
    supplierIdx: number;
    shopId: string;
    recordedBy: string;
    daysAgo: number;
    paidRatio: number;
    method: PaymentMethod;
    productIndices: readonly number[];
  }> = [
    { supplierIdx: 0, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.owner, daysAgo: 20, paidRatio: 1, method: 'bank', productIndices: [0, 1, 2] },
    { supplierIdx: 0, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.owner, daysAgo: 15, paidRatio: 0.7, method: 'cash', productIndices: [3, 4, 5] },
    { supplierIdx: 0, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.manager, daysAgo: 10, paidRatio: 1, method: 'cash', productIndices: [6, 7, 8] },
    { supplierIdx: 1, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.manager, daysAgo: 14, paidRatio: 0.8, method: 'bkash', productIndices: [9, 10, 11] },
    { supplierIdx: 1, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.owner, daysAgo: 8, paidRatio: 0.6, method: 'cash', productIndices: [12, 13, 14, 15, 16] },
    { supplierIdx: 3, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.owner, daysAgo: 12, paidRatio: 0.75, method: 'bank', productIndices: [17, 18] },
    { supplierIdx: 2, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.manager, daysAgo: 6, paidRatio: 1, method: 'nagad', productIndices: [19, 20, 21] },
    { supplierIdx: 5, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.manager, daysAgo: 4, paidRatio: 0.5, method: 'cash', productIndices: [22, 23, 24] },
    { supplierIdx: 4, shopId: DEMO_SHOP_ONE_ID, recordedBy: USER_IDS.owner, daysAgo: 1, paidRatio: 1, method: 'cash', productIndices: [25, 26] },
    { supplierIdx: 6, shopId: DEMO_SHOP_TWO_ID, recordedBy: USER_IDS.shop2Owner, daysAgo: 3, paidRatio: 1, method: 'cash', productIndices: [27] },
  ];

  for (let idx = 0; idx < purchaseGroups.length; idx += 1) {
    const group = mustAt(purchaseGroups, idx, 'purchaseGroup');
    const purchaseId = makeUuid('82000000-0000-4000-8000', idx + 1);
    const purchasedAt = subDays(now, group.daysAgo);
    const supplier = mustAt(suppliers, group.supplierIdx, 'supplier');
    const invoiceNo = `PUR-${String(idx + 1).padStart(4, '0')}`;

    const lines = group.productIndices.map((pIdx) => {
      const product = mustAt(products, pIdx, 'product');
      const qty = Math.max(10, product.initialStock);
      const netTotalPaisa = calculateLineItemNetPaisa({
        quantity: qty,
        unitPricePaisa: product.purchasePricePaisa,
      });
      return { product, qty, netTotalPaisa };
    });

    const totals = calculateInvoiceTotals({
      lines: lines.map((l) => ({
        quantity: l.qty,
        unitPricePaisa: l.product.purchasePricePaisa,
        lineDiscountPaisa: 0,
      })),
      orderDiscountMode: 'fixed',
      orderDiscountValue: 0,
    });

    const paidPaisa =
      group.paidRatio === 1
        ? totals.grandTotalPaisa
        : Math.round((totals.grandTotalPaisa * group.paidRatio) / 100) * 100;
    const paymentStatus = derivePaymentStatus(totals.grandTotalPaisa, paidPaisa);

    await prisma.purchase.create({
      data: {
        id: purchaseId,
        shopId: group.shopId,
        invoiceNo,
        supplierId: supplier.id,
        subtotalPaisa: totals.subtotalPaisa,
        discountPaisa: 0,
        taxPaisa: 0,
        grandTotalPaisa: totals.grandTotalPaisa,
        paidPaisa,
        paymentStatus,
        status: 'completed',
        note: `${supplier.companyName} থেকে মালামাল ক্রয়`,
        purchasedBy: group.recordedBy,
        purchasedAt,
      },
    });

    await prisma.purchaseItem.createMany({
      data: lines.map((l) => ({
        id: makeUuid('83000000-0000-4000-8000', purItemSeq++),
        purchaseId,
        productId: l.product.id,
        variantId: null,
        productName: l.product.name,
        unitName: l.product.baseUnit,
        baseQuantity: l.qty,
        displayQuantity: l.qty,
        conversionFactor: 1,
        unitCostPaisa: l.product.purchasePricePaisa,
        discountPaisa: 0,
        netTotalPaisa: l.netTotalPaisa,
        batchNumber: l.product.batchNumber,
        expiryDate: toUtcDate(l.product.expiryDate),
      })),
    });

    await prisma.stockMovement.createMany({
      data: lines.map((l) => ({
        id: makeUuid('60000000-0000-4000-8000', mvSeq++),
        shopId: group.shopId,
        productId: l.product.id,
        variantId: null,
        movementType: 'PURCHASE',
        quantityDelta: l.qty,
        unitCostPaisa: l.product.purchasePricePaisa,
        batchNumber: l.product.batchNumber,
        expiryDate: toUtcDate(l.product.expiryDate),
        referenceType: 'purchase',
        referenceId: purchaseId,
        note: `ক্রয় চালান ${invoiceNo}`,
        createdBy: group.recordedBy,
        createdAt: purchasedAt,
      })),
    });

    await prisma.ledgerEntry.create({
      data: {
        id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
        shopId: group.shopId,
        partyType: 'supplier',
        partyId: supplier.id,
        entryType: 'PURCHASE_BILL',
        debitPaisa: 0,
        creditPaisa: totals.grandTotalPaisa,
        referenceType: 'purchase',
        referenceId: purchaseId,
        note: `ক্রয় বিল ${invoiceNo}`,
        entryDate: purchasedAt,
      },
    });

    if (paidPaisa > 0) {
      const paymentId = makeUuid('a1000000-0000-4000-8000', paySeq++);
      await prisma.payment.create({
        data: {
          id: paymentId,
          shopId: group.shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          referenceType: 'purchase',
          referenceId: purchaseId,
          direction: 'out',
          method: group.method,
          amountPaisa: paidPaisa,
          note: `ক্রয় বাবদ পরিশোধ (${invoiceNo})`,
          paidAt: purchasedAt,
          recordedBy: group.recordedBy,
        },
      });
      await prisma.ledgerEntry.create({
        data: {
          id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
          shopId: group.shopId,
          partyType: 'supplier',
          partyId: supplier.id,
          entryType: 'PURCHASE_PAYMENT',
          debitPaisa: paidPaisa,
          creditPaisa: 0,
          referenceType: 'payment',
          referenceId: paymentId,
          note: `ক্রয়ের বিপরীতে পরিশোধ (${invoiceNo})`,
          entryDate: purchasedAt,
        },
      });
      await prisma.cashbookEntry.create({
        data: {
          id: makeUuid('c1000000-0000-4000-8000', cbSeq++),
          shopId: group.shopId,
          entryType: 'CASH_OUT',
          paymentMethod: group.method,
          amountPaisa: paidPaisa,
          categoryLabel: 'পণ্য ক্রয়',
          referenceType: 'purchase',
          referenceId: purchaseId,
          note: supplier.companyName,
          entryAt: purchasedAt,
          recordedBy: group.recordedBy,
        },
      });
    }

    await prisma.auditLog.create({
      data: {
        id: makeUuid('d1000000-0000-4000-8000', auditSeq++),
        shopId: group.shopId,
        actorUserId: group.recordedBy,
        action: 'PURCHASE_CREATED',
        entityType: 'purchase',
        entityId: purchaseId,
        metadata: { invoiceNo, grandTotalPaisa: totals.grandTotalPaisa },
        createdAt: purchasedAt,
      },
    });
  }

  // Stock adjustment to make product #17 (Dove soap) out of stock cleanly
  const outProduct = mustAt(products, 16, 'outProduct');
  await prisma.stockMovement.create({
    data: {
      id: makeUuid('60000000-0000-4000-8000', mvSeq++),
      shopId: DEMO_SHOP_ONE_ID,
      productId: outProduct.id,
      variantId: null,
      movementType: 'ADJUSTMENT_OUT',
      quantityDelta: -10,
      unitCostPaisa: outProduct.purchasePricePaisa,
      batchNumber: outProduct.batchNumber,
      expiryDate: toUtcDate(outProduct.expiryDate),
      referenceType: 'adjustment',
      referenceId: makeUuid('69000000-0000-4000-8000', 1),
      note: 'ড্যামেজ/মেয়াদ যাচাইয়ে স্টক সমন্বয়',
      createdBy: USER_IDS.manager,
      createdAt: subDays(now, 2),
    },
  });

  const saleBlueprints: ReadonlyArray<{
    shopId: string;
    customerIdx: number | null;
    soldBy: string;
    daysAgo: number;
    hour: number;
    discountPaisa: number;
    paidRatio: number;
    method: PaymentMethod;
    lines: ReadonlyArray<{
      productIdx: number;
      qty: number;
      usePack?: boolean;
      variantIdx?: number;
    }>;
  }> = [
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 0, soldBy: USER_IDS.owner, daysAgo: 0, hour: 10, discountPaisa: 500, paidRatio: 1, method: 'cash', lines: [{ productIdx: 0, qty: 2 }, { productIdx: 3, qty: 1 }, { productIdx: 4, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 2, soldBy: USER_IDS.manager, daysAgo: 0, hour: 13, discountPaisa: 0, paidRatio: 1, method: 'bkash', lines: [{ productIdx: 9, qty: 3, variantIdx: 2 }, { productIdx: 12, qty: 1 }, { productIdx: 13, qty: 1 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 1, soldBy: USER_IDS.owner, daysAgo: 0, hour: 16, discountPaisa: 2000, paidRatio: 0.6, method: 'cash', lines: [{ productIdx: 0, qty: 4 }, { productIdx: 2, qty: 5 }, { productIdx: 8, qty: 6 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: null, soldBy: USER_IDS.cashier, daysAgo: 1, hour: 11, discountPaisa: 0, paidRatio: 1, method: 'nagad', lines: [{ productIdx: 19, qty: 4 }, { productIdx: 21, qty: 1 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 3, soldBy: USER_IDS.owner, daysAgo: 1, hour: 17, discountPaisa: 1000, paidRatio: 0, method: 'cash', lines: [{ productIdx: 17, qty: 1, variantIdx: 0 }, { productIdx: 20, qty: 1 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 4, soldBy: USER_IDS.manager, daysAgo: 2, hour: 12, discountPaisa: 0, paidRatio: 1, method: 'bkash', lines: [{ productIdx: 14, qty: 2 }, { productIdx: 15, qty: 1 }, { productIdx: 24, qty: 3 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 5, soldBy: USER_IDS.owner, daysAgo: 2, hour: 18, discountPaisa: 500, paidRatio: 0.5, method: 'cash', lines: [{ productIdx: 1, qty: 3 }, { productIdx: 5, qty: 4 }, { productIdx: 10, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: null, soldBy: USER_IDS.cashier, daysAgo: 3, hour: 14, discountPaisa: 0, paidRatio: 1, method: 'cash', lines: [{ productIdx: 25, qty: 5 }, { productIdx: 26, qty: 10 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 6, soldBy: USER_IDS.owner, daysAgo: 3, hour: 18, discountPaisa: 1500, paidRatio: 1, method: 'card', lines: [{ productIdx: 18, qty: 1 }, { productIdx: 22, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 7, soldBy: USER_IDS.manager, daysAgo: 4, hour: 12, discountPaisa: 0, paidRatio: 0.4, method: 'cash', lines: [{ productIdx: 23, qty: 3 }, { productIdx: 19, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 8, soldBy: USER_IDS.owner, daysAgo: 5, hour: 15, discountPaisa: 0, paidRatio: 1, method: 'rocket', lines: [{ productIdx: 7, qty: 2 }, { productIdx: 6, qty: 3 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 9, soldBy: USER_IDS.manager, daysAgo: 6, hour: 16, discountPaisa: 500, paidRatio: 1, method: 'cash', lines: [{ productIdx: 11, qty: 2 }, { productIdx: 9, qty: 4 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 0, soldBy: USER_IDS.owner, daysAgo: 8, hour: 11, discountPaisa: 1000, paidRatio: 0.7, method: 'cash', lines: [{ productIdx: 0, qty: 3 }, { productIdx: 3, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 1, soldBy: USER_IDS.owner, daysAgo: 11, hour: 14, discountPaisa: 2500, paidRatio: 1, method: 'bank', lines: [{ productIdx: 8, qty: 5 }, { productIdx: 4, qty: 8 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: null, soldBy: USER_IDS.cashier, daysAgo: 13, hour: 17, discountPaisa: 0, paidRatio: 1, method: 'cash', lines: [{ productIdx: 2, qty: 3 }, { productIdx: 10, qty: 2 }] },
    { shopId: DEMO_SHOP_ONE_ID, customerIdx: 4, soldBy: USER_IDS.owner, daysAgo: 16, hour: 15, discountPaisa: 0, paidRatio: 1, method: 'bkash', lines: [{ productIdx: 13, qty: 2 }, { productIdx: 15, qty: 2 }] },
    { shopId: DEMO_SHOP_TWO_ID, customerIdx: 10, soldBy: USER_IDS.shop2Owner, daysAgo: 0, hour: 12, discountPaisa: 0, paidRatio: 1, method: 'cash', lines: [{ productIdx: 27, qty: 2 }] },
    { shopId: DEMO_SHOP_TWO_ID, customerIdx: 11, soldBy: USER_IDS.shop2Owner, daysAgo: 1, hour: 16, discountPaisa: 500, paidRatio: 0.5, method: 'bkash', lines: [{ productIdx: 27, qty: 3 }] },
  ];

  for (let idx = 0; idx < saleBlueprints.length; idx += 1) {
    const bp = mustAt(saleBlueprints, idx, 'saleBlueprint');
    const saleId = makeUuid('85000000-0000-4000-8000', idx + 1);
    const soldAt = calendarSlot(now, bp.daysAgo, bp.hour, 15);
    const customer = bp.customerIdx !== null ? mustAt(customers, bp.customerIdx, 'customer') : null;
    const invoiceNo = `INV-${String(idx + 1).padStart(4, '0')}`;

    const preparedLines = bp.lines.map((line) => {
      const product = mustAt(products, line.productIdx, 'product');
      const variant = line.variantIdx !== undefined ? mustAt(variants, line.variantIdx, 'variant') : null;
      const factor = line.usePack && product.packUnit ? product.packConversionFactor : 1;
      const baseQuantity = convertToBaseUnitQuantity(line.qty, factor);
      const baseSell = variant ? variant.sellingPricePaisa : product.sellingPricePaisa;
      const baseCost = variant ? variant.purchasePricePaisa : product.purchasePricePaisa;
      const unitPricePaisa = line.usePack && product.packUnit ? product.wholesalePricePaisa * factor : baseSell;
      const netTotalPaisa = calculateLineItemNetPaisa({
        quantity: line.qty,
        unitPricePaisa,
      });

      return {
        product,
        variant,
        productName: variant ? `${product.name} (${variant.name})` : product.name,
        unitName: line.usePack && product.packUnit ? product.packUnit : product.baseUnit,
        baseQuantity,
        displayQuantity: line.qty,
        conversionFactor: factor,
        unitPricePaisa,
        costPricePaisa: baseCost,
        netTotalPaisa,
      };
    });

    const totals = calculateInvoiceTotals({
      lines: preparedLines.map((l) => ({
        quantity: l.displayQuantity,
        unitPricePaisa: l.unitPricePaisa,
        lineDiscountPaisa: 0,
      })),
      orderDiscountMode: 'fixed',
      orderDiscountValue: bp.discountPaisa,
      taxRatePercent: 0,
      roundToTaka: false,
    });

    const paidPaisa =
      bp.paidRatio === 1
        ? totals.grandTotalPaisa
        : bp.paidRatio === 0
          ? 0
          : Math.round((totals.grandTotalPaisa * bp.paidRatio) / 100) * 100;
    const paymentStatus = derivePaymentStatus(totals.grandTotalPaisa, paidPaisa);

    await prisma.sale.create({
      data: {
        id: saleId,
        shopId: bp.shopId,
        invoiceNo,
        customerId: customer?.id ?? null,
        subtotalPaisa: totals.subtotalPaisa,
        discountPaisa: totals.orderDiscountPaisa,
        taxPaisa: totals.taxPaisa,
        roundOffPaisa: totals.roundOffPaisa,
        grandTotalPaisa: totals.grandTotalPaisa,
        paidPaisa,
        paymentStatus,
        status: 'completed',
        note: customer ? `${customer.name}-এর কাছে বিক্রি` : 'নগদ কাউন্টার বিক্রি',
        soldBy: bp.soldBy,
        soldAt,
      },
    });

    await prisma.saleItem.createMany({
      data: preparedLines.map((l) => ({
        id: makeUuid('86000000-0000-4000-8000', saleItemSeq++),
        saleId,
        productId: l.product.id,
        variantId: l.variant?.id ?? null,
        productName: l.productName,
        unitName: l.unitName,
        baseQuantity: l.baseQuantity,
        displayQuantity: l.displayQuantity,
        conversionFactor: l.conversionFactor,
        unitPricePaisa: l.unitPricePaisa,
        costPricePaisa: l.costPricePaisa,
        discountPaisa: 0,
        netTotalPaisa: l.netTotalPaisa,
      })),
    });

    await prisma.stockMovement.createMany({
      data: preparedLines.map((l) => ({
        id: makeUuid('60000000-0000-4000-8000', mvSeq++),
        shopId: bp.shopId,
        productId: l.product.id,
        variantId: l.variant?.id ?? null,
        movementType: 'SALE',
        quantityDelta: -l.baseQuantity,
        unitCostPaisa: l.costPricePaisa,
        batchNumber: l.product.batchNumber,
        expiryDate: toUtcDate(l.product.expiryDate),
        referenceType: 'sale',
        referenceId: saleId,
        note: `বিক্রয় চালান ${invoiceNo}`,
        createdBy: bp.soldBy,
        createdAt: soldAt,
      })),
    });

    if (customer) {
      await prisma.ledgerEntry.create({
        data: {
          id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
          shopId: bp.shopId,
          partyType: 'customer',
          partyId: customer.id,
          entryType: 'SALE_CHARGE',
          debitPaisa: totals.grandTotalPaisa,
          creditPaisa: 0,
          referenceType: 'sale',
          referenceId: saleId,
          note: `বিক্রি ${invoiceNo}`,
          entryDate: soldAt,
        },
      });
    }

    if (paidPaisa > 0) {
      const paymentId = makeUuid('a1000000-0000-4000-8000', paySeq++);
      await prisma.payment.create({
        data: {
          id: paymentId,
          shopId: bp.shopId,
          partyType: customer ? 'customer' : null,
          partyId: customer?.id ?? null,
          referenceType: 'sale',
          referenceId: saleId,
          direction: 'in',
          method: bp.method,
          amountPaisa: paidPaisa,
          note: `বিক্রি ${invoiceNo} আদায়`,
          paidAt: soldAt,
          recordedBy: bp.soldBy,
        },
      });

      if (customer) {
        await prisma.ledgerEntry.create({
          data: {
            id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
            shopId: bp.shopId,
            partyType: 'customer',
            partyId: customer.id,
            entryType: 'SALE_PAYMENT',
            debitPaisa: 0,
            creditPaisa: paidPaisa,
            referenceType: 'payment',
            referenceId: paymentId,
            note: `পেমেন্ট আদায় (${invoiceNo})`,
            entryDate: soldAt,
          },
        });
      }

      await prisma.cashbookEntry.create({
        data: {
          id: makeUuid('c1000000-0000-4000-8000', cbSeq++),
          shopId: bp.shopId,
          entryType: 'CASH_IN',
          paymentMethod: bp.method,
          amountPaisa: paidPaisa,
          categoryLabel: 'পণ্য বিক্রি',
          referenceType: 'sale',
          referenceId: saleId,
          note: customer ? customer.name : 'নগদ বিক্রি',
          entryAt: soldAt,
          recordedBy: bp.soldBy,
        },
      });
    }

    await prisma.auditLog.create({
      data: {
        id: makeUuid('d1000000-0000-4000-8000', auditSeq++),
        shopId: bp.shopId,
        actorUserId: bp.soldBy,
        action: 'SALE_CREATED',
        entityType: 'sale',
        entityId: saleId,
        metadata: { invoiceNo, grandTotalPaisa: totals.grandTotalPaisa },
        createdAt: soldAt,
      },
    });
  }

  // Due collection from customer #2
  const dueCollectionDate = calendarSlot(now, 0, 14, 30);
  const dueCustomer = mustAt(customers, 1, 'dueCustomer');
  const dueCollectId = makeUuid('a1000000-0000-4000-8000', paySeq++);
  await prisma.payment.create({
    data: {
      id: dueCollectId,
      shopId: DEMO_SHOP_ONE_ID,
      partyType: 'customer',
      partyId: dueCustomer.id,
      referenceType: 'due_collection',
      referenceId: dueCustomer.id,
      direction: 'in',
      method: 'bkash',
      amountPaisa: 50000,
      note: 'পূর্বের বাকি থেকে আদায়',
      paidAt: dueCollectionDate,
      recordedBy: USER_IDS.owner,
    },
  });
  await prisma.ledgerEntry.create({
    data: {
      id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
      shopId: DEMO_SHOP_ONE_ID,
      partyType: 'customer',
      partyId: dueCustomer.id,
      entryType: 'DUE_COLLECTION',
      debitPaisa: 0,
      creditPaisa: 50000,
      referenceType: 'payment',
      referenceId: dueCollectId,
      note: 'বাকি আদায় (বিকাশ)',
      entryDate: dueCollectionDate,
    },
  });
  await prisma.cashbookEntry.create({
    data: {
      id: makeUuid('c1000000-0000-4000-8000', cbSeq++),
      shopId: DEMO_SHOP_ONE_ID,
      entryType: 'CASH_IN',
      paymentMethod: 'bkash',
      amountPaisa: 50000,
      categoryLabel: 'বাকি আদায়',
      referenceType: 'payment',
      referenceId: dueCollectId,
      note: dueCustomer.name,
      entryAt: dueCollectionDate,
      recordedBy: USER_IDS.owner,
    },
  });

  // Supplier payment to supplier #2
  const supPayDate = calendarSlot(now, 1, 15, 0);
  const paySupplier = mustAt(suppliers, 1, 'paySupplier');
  const supPayId = makeUuid('a1000000-0000-4000-8000', paySeq++);
  await prisma.payment.create({
    data: {
      id: supPayId,
      shopId: DEMO_SHOP_ONE_ID,
      partyType: 'supplier',
      partyId: paySupplier.id,
      referenceType: 'supplier_payment',
      referenceId: paySupplier.id,
      direction: 'out',
      method: 'bkash',
      amountPaisa: 300000,
      note: 'বাকি পাওনা পরিশোধ',
      paidAt: supPayDate,
      recordedBy: USER_IDS.owner,
    },
  });
  await prisma.ledgerEntry.create({
    data: {
      id: makeUuid('b1000000-0000-4000-8000', ledSeq++),
      shopId: DEMO_SHOP_ONE_ID,
      partyType: 'supplier',
      partyId: paySupplier.id,
      entryType: 'SUPPLIER_PAYMENT',
      debitPaisa: 300000,
      creditPaisa: 0,
      referenceType: 'payment',
      referenceId: supPayId,
      note: 'সাপ্লায়ার পরিশোধ (বিকাশ)',
      entryDate: supPayDate,
    },
  });
  await prisma.cashbookEntry.create({
    data: {
      id: makeUuid('c1000000-0000-4000-8000', cbSeq++),
      shopId: DEMO_SHOP_ONE_ID,
      entryType: 'CASH_OUT',
      paymentMethod: 'bkash',
      amountPaisa: 300000,
      categoryLabel: 'সাপ্লায়ার পরিশোধ',
      referenceType: 'payment',
      referenceId: supPayId,
      note: paySupplier.companyName,
      entryAt: supPayDate,
      recordedBy: USER_IDS.owner,
    },
  });

  const ec = (idx: number) => mustAt(expenseCategories, idx - 1, 'expenseCategory').id;
  const expenseSeeds: ReadonlyArray<{
    shopId: string;
    categoryId: string;
    title: string;
    amountPaisa: number;
    method: PaymentMethod;
    daysAgo: number;
    hour: number;
    recordedBy: string;
  }> = [
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(5), title: 'সকালের চা-নাস্তা ও পানি', amountPaisa: 18000, method: 'cash', daysAgo: 0, hour: 11, recordedBy: USER_IDS.manager },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(4), title: 'মালামাল ভ্যান ভাড়া', amountPaisa: 45000, method: 'cash', daysAgo: 1, hour: 15, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(5), title: 'পলিথিন ও প্যাকেজিং ব্যাগ', amountPaisa: 32000, method: 'cash', daysAgo: 2, hour: 13, recordedBy: USER_IDS.manager },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(4), title: 'রিকশা ও কুলি খরচ', amountPaisa: 25000, method: 'cash', daysAgo: 3, hour: 16, recordedBy: USER_IDS.manager },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(2), title: 'দোকানের বিদ্যুৎ বিল', amountPaisa: 385000, method: 'bkash', daysAgo: 4, hour: 11, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(2), title: 'ইন্টারনেট ও মোবাইল রিচার্জ', amountPaisa: 120000, method: 'nagad', daysAgo: 5, hour: 14, recordedBy: USER_IDS.manager },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(5), title: 'রসিদ প্রিন্টার থার্মাল পেপার রোল', amountPaisa: 40000, method: 'cash', daysAgo: 6, hour: 12, recordedBy: USER_IDS.manager },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(5), title: 'কাস্টমার আপ্যায়ন খরচ', amountPaisa: 22000, method: 'cash', daysAgo: 8, hour: 15, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(3), title: 'হেল্পার সাপ্তাহিক মজুরি', amountPaisa: 250000, method: 'cash', daysAgo: 9, hour: 18, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(3), title: 'ম্যানেজার অগ্রিম বেতন', amountPaisa: 800000, method: 'cash', daysAgo: 11, hour: 12, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(4), title: 'ট্রাক লোডিং-আনলোডিং', amountPaisa: 65000, method: 'cash', daysAgo: 13, hour: 16, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_ONE_ID, categoryId: ec(1), title: 'মাসিক দোকান ভাড়া', amountPaisa: 1800000, method: 'bank', daysAgo: 16, hour: 11, recordedBy: USER_IDS.owner },
    { shopId: DEMO_SHOP_TWO_ID, categoryId: ec(6), title: 'শোরুম পরিষ্কার ও ডেকোরেশন', amountPaisa: 35000, method: 'cash', daysAgo: 0, hour: 11, recordedBy: USER_IDS.shop2Owner },
    { shopId: DEMO_SHOP_TWO_ID, categoryId: ec(6), title: 'প্যাকেজিং ব্যাগ ও রিবন', amountPaisa: 28000, method: 'bkash', daysAgo: 2, hour: 15, recordedBy: USER_IDS.shop2Owner },
  ];

  for (let idx = 0; idx < expenseSeeds.length; idx += 1) {
    const item = mustAt(expenseSeeds, idx, 'expenseSeed');
    const expenseId = makeUuid('e0000000-0000-4000-8000', idx + 1);
    const spentAt = calendarSlot(now, item.daysAgo, item.hour, 30);

    await prisma.expense.create({
      data: {
        id: expenseId,
        shopId: item.shopId,
        categoryId: item.categoryId,
        title: item.title,
        amountPaisa: item.amountPaisa,
        paymentMethod: item.method,
        note: null,
        spentAt,
        recordedBy: item.recordedBy,
      },
    });

    await prisma.cashbookEntry.create({
      data: {
        id: makeUuid('c1000000-0000-4000-8000', cbSeq++),
        shopId: item.shopId,
        entryType: 'CASH_OUT',
        paymentMethod: item.method,
        amountPaisa: item.amountPaisa,
        categoryLabel: 'দোকানের খরচ',
        referenceType: 'expense',
        referenceId: expenseId,
        note: item.title,
        entryAt: spentAt,
        recordedBy: item.recordedBy,
      },
    });

    await prisma.auditLog.create({
      data: {
        id: makeUuid('d1000000-0000-4000-8000', auditSeq++),
        shopId: item.shopId,
        actorUserId: item.recordedBy,
        action: 'EXPENSE_CREATED',
        entityType: 'expense',
        entityId: expenseId,
        metadata: { title: item.title, amountPaisa: item.amountPaisa },
        createdAt: spentAt,
      },
    });
  }

  console.warn('[HisabPottro Seed] Full meaningful Bangladeshi retail demo seed completed successfully.');
}

main()
  .catch((error: unknown) => {
    console.error('[HisabPottro Seed] Failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
