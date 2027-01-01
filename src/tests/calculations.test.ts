import { describe, expect, it } from 'vitest';

import {
  calculateStockValuePaisa,
  calculateWeightedAverageCostPaisa,
  canFulfillStock,
  convertToBaseUnitQuantity,
} from '../common/utils/calculations/inventory.calculation';
import {
  calculateDueAmountPaisa,
  derivePaymentStatus,
} from '../common/utils/calculations/payment.calculation';
import {
  calculateGrossProfitPaisa,
  calculateNetProfitPaisa,
  calculateProfitMarginPercent,
} from '../common/utils/calculations/profit.calculation';
import {
  calculateInvoiceTotals,
  calculateReturnLineRefundPaisa,
} from '../common/utils/calculations/sales.calculation';
import {
  normalizeBangladeshPhone,
  normalizeDigitsToEnglish,
} from '../common/utils/digits';
import { isTrustedCloudinaryUrl } from '../config/cloudinary';
import { env } from '../config/env';

describe('Financial & Inventory Calculations', () => {
  it('computes invoice totals with line discount, order percent discount, VAT, and taka rounding', () => {
    const result = calculateInvoiceTotals({
      lines: [
        { quantity: 2, unitPricePaisa: 12550, lineDiscountPaisa: 100 },
        { quantity: 1.5, unitPricePaisa: 10000 },
      ],
      orderDiscountMode: 'percent',
      orderDiscountValue: 10,
      taxRatePercent: 5,
      roundToTaka: true,
    });

    // Line 1: 25100 - 100 = 25000; Line 2: 15000 -> subtotal = 40000
    // 10% order discount = 4000 -> taxable = 36000
    // 5% tax = 1800 -> rawTotal = 37800
    expect(result.subtotalPaisa).toBe(40000);
    expect(result.orderDiscountPaisa).toBe(4000);
    expect(result.taxablePaisa).toBe(36000);
    expect(result.taxPaisa).toBe(1800);
    expect(result.grandTotalPaisa).toBe(37800);
    expect(result.roundOffPaisa).toBe(0);
  });

  it('rounds odd paisa totals to nearest taka when roundToTaka is enabled', () => {
    const result = calculateInvoiceTotals({
      lines: [{ quantity: 1, unitPricePaisa: 10040 }],
      taxRatePercent: 5,
      roundToTaka: true,
    });

    // 10040 + 502 = 10542 -> rounds to 10500 (-42 roundOff)
    expect(result.rawTotalPaisa).toBe(10542);
    expect(result.grandTotalPaisa).toBe(10500);
    expect(result.roundOffPaisa).toBe(-42);
  });

  it('calculates proportional return refund across discounted invoices', () => {
    const refund = calculateReturnLineRefundPaisa({
      originalLineNetPaisa: 20000,
      originalSubtotalPaisa: 40000,
      originalGrandTotalPaisa: 36000,
      originalQty: 4,
      returnQty: 1,
    });
    expect(refund).toBe(4500);
  });

  it('computes weighted average cost and base unit stock math safely', () => {
    const wac = calculateWeightedAverageCostPaisa({
      existingQty: 10,
      existingAvgCostPaisa: 5000,
      incomingQty: 10,
      incomingUnitCostPaisa: 6000,
    });
    expect(wac).toBe(5500);
    expect(convertToBaseUnitQuantity(2.5, 12)).toBe(30);
    expect(calculateStockValuePaisa(15, 5500)).toBe(82500);
  });

  it('enforces negative stock guard unless explicitly allowed', () => {
    expect(
      canFulfillStock({
        currentQty: 5,
        requestedBaseQty: 6,
        allowNegativeStock: false,
      })
    ).toEqual({ allowed: false, remainingQty: -1 });

    expect(
      canFulfillStock({
        currentQty: 5,
        requestedBaseQty: 6,
        allowNegativeStock: true,
      })
    ).toEqual({ allowed: true, remainingQty: -1 });
  });

  it('derives due amount, payment status, gross/net profit, and margin', () => {
    expect(calculateDueAmountPaisa(50000, 30000)).toBe(20000);
    expect(derivePaymentStatus(50000, 50000)).toBe('paid');
    expect(derivePaymentStatus(50000, 15000)).toBe('partial');
    expect(derivePaymentStatus(50000, 0)).toBe('due');

    const gross = calculateGrossProfitPaisa(100000, 75000);
    const net = calculateNetProfitPaisa(gross, 10000);
    expect(gross).toBe(25000);
    expect(net).toBe(15000);
    expect(calculateProfitMarginPercent(net, 100000)).toBe(15);
  });
});

describe('Bengali Normalization & Trusted Media URLs', () => {
  it('normalizes Bengali digits and Bangladesh phone prefixes', () => {
    expect(normalizeDigitsToEnglish('১২৩৪')).toBe('1234');
    expect(normalizeBangladeshPhone('+৮৮০১৭১১-১১২২৩৩')).toBe('01711112233');
    expect(normalizeBangladeshPhone('8801811223344')).toBe('01811223344');
  });

  it('accepts only HTTPS res.cloudinary.com URLs', () => {
    const allowedCloud = env.CLOUDINARY_CLOUD_NAME || 'demo';
    expect(
      isTrustedCloudinaryUrl(
        `https://res.cloudinary.com/${allowedCloud}/image/upload/v1/sample.webp`
      )
    ).toBe(true);
    expect(
      isTrustedCloudinaryUrl(
        `http://res.cloudinary.com/${allowedCloud}/image/upload/a.png`
      )
    ).toBe(false);
    expect(isTrustedCloudinaryUrl('https://evil.example.com/payload.png')).toBe(
      false
    );
    if (env.CLOUDINARY_CLOUD_NAME) {
      expect(
        isTrustedCloudinaryUrl(
          'https://res.cloudinary.com/__untrusted_other_cloud__/image/upload/a.png'
        )
      ).toBe(false);
    }
  });
});
