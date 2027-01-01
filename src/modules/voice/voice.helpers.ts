import type { PaymentMethod, UserRole } from '@prisma/client';
import { format } from 'date-fns';
import { Decimal } from 'decimal.js';

import {
  hasPermission,
  type PermissionKey,
} from '../../common/constants/permissions';
import { AppError } from '../../common/errors/AppError';
import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import type { VoiceIntentKind } from './voice.schema';

const EN_TO_BN_DIGITS: Record<string, string> = {
  '0': '০',
  '1': '১',
  '2': '২',
  '3': '৩',
  '4': '৪',
  '5': '৫',
  '6': '৬',
  '7': '৭',
  '8': '৮',
  '9': '৯',
};

export const METHOD_LABELS: Record<PaymentMethod, { bn: string; en: string }> = {
  cash: { bn: 'নগদ ক্যাশ', en: 'Cash' },
  bkash: { bn: 'বিকাশ', en: 'bKash' },
  nagad: { bn: 'নগদ অ্যাপ', en: 'Nagad' },
  rocket: { bn: 'রকেট', en: 'Rocket' },
  bank: { bn: 'ব্যাংক', en: 'Bank' },
  card: { bn: 'কার্ড', en: 'Card' },
  other: { bn: 'অন্যান্য', en: 'Other' },
};

export const PRESET_LABELS: Record<
  'today' | 'week' | 'month' | 'year' | 'all',
  { bn: string; en: string }
> = {
  today: { bn: 'আজ', en: 'Today' },
  week: { bn: 'এই সপ্তাহে', en: 'This week' },
  month: { bn: 'এই মাসে', en: 'This month' },
  year: { bn: 'এই বছরে', en: 'This year' },
  all: { bn: 'এখন পর্যন্ত', en: 'So far' },
};

export type VoicePendingAction =
  | {
      readonly kind: 'create_expense';
      readonly categoryId: string;
      readonly categoryName: string;
      readonly title: string;
      readonly amountPaisa: number;
      readonly paymentMethod: PaymentMethod;
      readonly summaryText: string;
    }
  | {
      readonly kind: 'collect_due';
      readonly customerId: string;
      readonly customerName: string;
      readonly currentDuePaisa: number;
      readonly amountPaisa: number;
      readonly method: PaymentMethod;
      readonly summaryText: string;
    }
  | {
      readonly kind: 'add_customer_due';
      readonly customerId: string;
      readonly customerName: string;
      readonly currentDuePaisa: number;
      readonly amountPaisa: number;
      readonly summaryText: string;
    }
  | {
      readonly kind: 'pay_supplier';
      readonly supplierId: string;
      readonly supplierName: string;
      readonly currentPayablePaisa: number;
      readonly amountPaisa: number;
      readonly method: PaymentMethod;
      readonly summaryText: string;
    };

export interface VoiceInterpretResult {
  readonly intent: VoiceIntentKind;
  readonly recognizedText: string;
  readonly replyText: string;
  readonly spokenText?: string;
  readonly source: 'gemini' | 'rule';
  readonly pendingAction: VoicePendingAction | null;
}

export interface ShopVoiceCategoryHint {
  readonly id: string;
  readonly name: string;
}

export interface ShopVoiceCustomerHint {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly currentDuePaisa: number;
  readonly totalPurchasePaisa: number;
  readonly totalPaidPaisa?: number;
  readonly saleCount?: number;
}

export interface ShopVoiceSupplierHint {
  readonly id: string;
  readonly name: string;
  readonly companyName: string;
  readonly phone: string;
  readonly currentPayablePaisa: number;
  readonly totalPurchasePaisa?: number;
  readonly totalPaidPaisa?: number;
  readonly purchaseCount?: number;
}

export interface ShopVoicePreloadedData {
  readonly shopName: string;
  readonly categories: readonly ShopVoiceCategoryHint[];
  readonly customers: readonly ShopVoiceCustomerHint[];
  readonly suppliers: readonly ShopVoiceSupplierHint[];
}

export function toBnDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (d) => EN_TO_BN_DIGITS[d] ?? d);
}

export function formatPaisa(paisa: number, locale: 'bn' | 'en'): string {
  const safe = Number.isFinite(paisa) ? Math.round(paisa) : 0;
  const isNeg = safe < 0;
  const abs = new Decimal(Math.abs(safe)).div(100).toFixed(2);
  const [intPart = '0', decPart = '00'] = abs.split('.');
  const grouped =
    intPart.length <= 3
      ? intPart
      : `${intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${intPart.slice(-3)}`;
  const body = `${grouped}.${decPart}`;
  const localized = locale === 'bn' ? toBnDigits(body) : body;
  return `${isNeg ? '-' : ''}৳ ${localized}`;
}

export function formatQty(qty: number, unit: string, locale: 'bn' | 'en'): string {
  const val = Number.isInteger(qty) ? String(qty) : qty.toFixed(2);
  return `${locale === 'bn' ? toBnDigits(val) : val} ${unit}`;
}

export function formatDhakaDate(date: Date | string, locale: 'bn' | 'en'): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const str = Number.isNaN(d.getTime()) ? '' : format(d, 'dd/MM/yyyy');
  return locale === 'bn' ? toBnDigits(str) : str;
}

export function scoreNameMatch(needle: string, haystack: string): number {
  const a = normalizeDigitsToEnglish(needle).trim().toLowerCase();
  const b = normalizeDigitsToEnglish(haystack).trim().toLowerCase();
  if (!a || !b) return 0;
  if (b === a) return 100;
  if (b.startsWith(a)) return 85;
  if (b.includes(a)) return 70;
  const tokens = a.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return 0;
  const hits = tokens.filter((t) => b.includes(t)).length;
  return hits > 0 ? Math.round((hits / tokens.length) * 60) : 0;
}

export function requireIntentPermission(
  role: UserRole,
  permission: PermissionKey,
  locale: 'bn' | 'en'
): void {
  if (!hasPermission(role, permission)) {
    throw AppError.forbidden(
      locale === 'bn'
        ? 'আপনার রোলের জন্য এই হিসাব দেখার বা সংরক্ষণের অনুমতি নেই'
        : 'Your role does not have permission for this voice action'
    );
  }
}

export function buildPendingProposal(params: {
  readonly kind: 'create_expense' | 'collect_due' | 'add_customer_due' | 'pay_supplier';
  readonly actorRole: UserRole;
  readonly locale: 'bn' | 'en';
  readonly amountPaisa: number | null;
  readonly paymentMethod: PaymentMethod;
  readonly partyQuery?: string | null;
  readonly title?: string | null;
  readonly categoryHint?: string | null;
  readonly recognizedText: string;
  readonly source: 'gemini' | 'rule';
  readonly shopData: ShopVoicePreloadedData;
}): VoiceInterpretResult {
  const {
    kind,
    actorRole,
    locale,
    amountPaisa,
    paymentMethod,
    partyQuery,
    title,
    categoryHint,
    recognizedText,
    source,
    shopData,
  } = params;
  const isBn = locale === 'bn';

  if (kind === 'create_expense') {
    requireIntentPermission(actorRole, 'expenses.manage', locale);
    if (!amountPaisa || amountPaisa <= 0) {
      return {
        intent: 'unknown',
        recognizedText,
        replyText: isBn
          ? 'খরচ যোগ করতে টাকার পরিমাণটি পরিষ্কারভাবে বলুন (যেমন: "চা নাস্তা ২৫০ টাকা খরচ লিখ")।'
          : 'Please specify a valid expense amount (e.g., "Record tea snacks expense 250 taka").',
        source,
        pendingAction: null,
      };
    }

    if (shopData.categories.length === 0) {
      throw AppError.badRequest(
        isBn
          ? 'দোকানে কোনো খরচের খাত তৈরি করা নেই'
          : 'No expense categories configured for this shop'
      );
    }

    const hint = categoryHint || title || recognizedText;
    const bestCategory =
      shopData.categories
        .map((cat) => ({ cat, score: scoreNameMatch(hint, cat.name) }))
        .sort((a, b) => b.score - a.score)
        .find((x) => x.score >= 45)?.cat ??
      shopData.categories.find(
        (c) =>
          c.name.includes('অন্যান্য') || c.name.toLowerCase().includes('other')
      ) ??
      shopData.categories[0]!;

    const cleanTitle =
      title?.trim() ||
      bestCategory.name ||
      (isBn ? 'দৈনিক খরচ (ভয়েস)' : 'Daily Expense (Voice)');
    const amountText = formatPaisa(amountPaisa, locale);
    const methodLabel = METHOD_LABELS[paymentMethod][locale];

    return {
      intent: 'create_expense',
      recognizedText,
      replyText: isBn
        ? `"${cleanTitle}" (${bestCategory.name}) বাবদ ${amountText} (${methodLabel}) খরচ হিসেবে সংরক্ষণ করতে চান?`
        : `Save expense "${cleanTitle}" (${bestCategory.name}) for ${amountText} (${methodLabel})?`,
      source,
      pendingAction: {
        kind: 'create_expense',
        categoryId: bestCategory.id,
        categoryName: bestCategory.name,
        title: cleanTitle,
        amountPaisa,
        paymentMethod,
        summaryText: `${cleanTitle} (${bestCategory.name}) — ${amountText} (${methodLabel})`,
      },
    };
  }

  if (kind === 'collect_due' || kind === 'add_customer_due') {
    requireIntentPermission(actorRole, 'parties.manage', locale);
    if (!amountPaisa || amountPaisa <= 0 || !partyQuery?.trim()) {
      return {
        intent: 'unknown',
        recognizedText,
        replyText: isBn
          ? 'কাস্টমারের নাম ও টাকার পরিমাণ পরিষ্কারভাবে বলুন (যেমন: "রফিকুলের কাছে ৫০০ টাকা বাকি আদায়")।'
          : 'Please include both customer name and amount.',
        source,
        pendingAction: null,
      };
    }

    const matchedCustomer = shopData.customers
      .map((c) => ({
        c,
        score: Math.max(
          scoreNameMatch(partyQuery, c.name),
          scoreNameMatch(partyQuery, c.phone)
        ),
      }))
      .sort((a, b) => b.score - a.score)
      .find((x) => x.score >= 45)?.c;

    if (!matchedCustomer) {
      return {
        intent: 'unknown',
        recognizedText,
        replyText: isBn
          ? `"${partyQuery}" নামে কোনো কাস্টমার পাওয়া যায়নি। পুরো নাম বা মোবাইল নম্বর বলুন।`
          : `No customer found matching "${partyQuery}".`,
        source,
        pendingAction: null,
      };
    }

    const amountText = formatPaisa(amountPaisa, locale);
    if (kind === 'collect_due') {
      if (matchedCustomer.currentDuePaisa <= 0) {
        return {
          intent: 'customer_due',
          recognizedText,
          replyText: isBn
            ? `কাস্টমার "${matchedCustomer.name}"-এর কোনো বকেয়া পাওনা নেই।`
            : `Customer "${matchedCustomer.name}" has no outstanding due.`,
          source,
          pendingAction: null,
        };
      }
      if (amountPaisa > matchedCustomer.currentDuePaisa) {
        return {
          intent: 'customer_due',
          recognizedText,
          replyText: isBn
            ? `"${matchedCustomer.name}"-এর বর্তমান বকেয়া ${formatPaisa(matchedCustomer.currentDuePaisa, 'bn')} — এর চেয়ে বেশি (${amountText}) আদায় করা যাবে না।`
            : `Customer "${matchedCustomer.name}" owes ${formatPaisa(matchedCustomer.currentDuePaisa, 'en')} — cannot collect ${amountText}.`,
          source,
          pendingAction: null,
        };
      }
      const methodLabel = METHOD_LABELS[paymentMethod][locale];
      return {
        intent: 'collect_due',
        recognizedText,
        replyText: isBn
          ? `কাস্টমার "${matchedCustomer.name}" থেকে ${amountText} (${methodLabel}) বাকি আদায় খাতায় তুলতে চান?`
          : `Collect ${amountText} (${methodLabel}) from customer "${matchedCustomer.name}"?`,
        source,
        pendingAction: {
          kind: 'collect_due',
          customerId: matchedCustomer.id,
          customerName: matchedCustomer.name,
          currentDuePaisa: matchedCustomer.currentDuePaisa,
          amountPaisa,
          method: paymentMethod,
          summaryText: isBn
            ? `${matchedCustomer.name} — বাকি আদায় ${amountText} (${methodLabel})`
            : `${matchedCustomer.name} — Collect ${amountText} (${methodLabel})`,
        },
      };
    }

    return {
      intent: 'add_customer_due',
      recognizedText,
      replyText: isBn
        ? `কাস্টমার "${matchedCustomer.name}"-এর খাতায় ${amountText} নতুন বাকি যোগ করতে চান?`
        : `Add ${amountText} new due to customer "${matchedCustomer.name}"?`,
      source,
      pendingAction: {
        kind: 'add_customer_due',
        customerId: matchedCustomer.id,
        customerName: matchedCustomer.name,
        currentDuePaisa: matchedCustomer.currentDuePaisa,
        amountPaisa,
        summaryText: isBn
          ? `${matchedCustomer.name} — নতুন বাকি ${amountText}`
          : `${matchedCustomer.name} — Add Due ${amountText}`,
      },
    };
  }

  // pay_supplier
  requireIntentPermission(actorRole, 'parties.manage', locale);
  if (!amountPaisa || amountPaisa <= 0 || !partyQuery?.trim()) {
    return {
      intent: 'unknown',
      recognizedText,
      replyText: isBn
        ? 'সাপ্লায়ারের নাম ও পরিশোধের পরিমাণ বলুন (যেমন: "করিম ট্রেডার্সকে ২০০০ টাকা পরিশোধ")।'
        : 'Please include supplier name and payment amount.',
      source,
      pendingAction: null,
    };
  }

  const matchedSupplier = shopData.suppliers
    .map((s) => ({
      s,
      score: Math.max(
        scoreNameMatch(partyQuery, s.companyName),
        scoreNameMatch(partyQuery, s.name)
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .find((x) => x.score >= 45)?.s;

  if (!matchedSupplier) {
    return {
      intent: 'unknown',
      recognizedText,
      replyText: isBn
        ? `"${partyQuery}" নামে কোনো সাপ্লায়ার পাওয়া যায়নি।`
        : `No supplier found matching "${partyQuery}".`,
      source,
      pendingAction: null,
    };
  }

  const amountText = formatPaisa(amountPaisa, locale);
  if (matchedSupplier.currentPayablePaisa <= 0) {
    return {
      intent: 'supplier_payable',
      recognizedText,
      replyText: isBn
        ? `সাপ্লায়ার "${matchedSupplier.companyName}"-এর কাছে কোনো বকেয়া দেনা নেই।`
        : `No payable due remaining for supplier "${matchedSupplier.companyName}".`,
      source,
      pendingAction: null,
    };
  }
  if (amountPaisa > matchedSupplier.currentPayablePaisa) {
    return {
      intent: 'supplier_payable',
      recognizedText,
      replyText: isBn
        ? `"${matchedSupplier.companyName}"-এর বর্তমান দেনা ${formatPaisa(matchedSupplier.currentPayablePaisa, 'bn')} — এর চেয়ে বেশি (${amountText}) পরিশোধ করা যাবে না।`
        : `Payable to "${matchedSupplier.companyName}" is ${formatPaisa(matchedSupplier.currentPayablePaisa, 'en')} — cannot pay ${amountText}.`,
      source,
      pendingAction: null,
    };
  }
  const methodLabel = METHOD_LABELS[paymentMethod][locale];
  return {
    intent: 'pay_supplier',
    recognizedText,
    replyText: isBn
      ? `সাপ্লায়ার "${matchedSupplier.companyName}"-কে ${amountText} (${methodLabel}) পরিশোধ করতে চান?`
      : `Pay ${amountText} (${methodLabel}) to supplier "${matchedSupplier.companyName}"?`,
    source,
    pendingAction: {
      kind: 'pay_supplier',
      supplierId: matchedSupplier.id,
      supplierName: matchedSupplier.companyName,
      currentPayablePaisa: matchedSupplier.currentPayablePaisa,
      amountPaisa,
      method: paymentMethod,
      summaryText: isBn
        ? `${matchedSupplier.companyName} — পরিশোধ ${amountText} (${methodLabel})`
        : `${matchedSupplier.companyName} — Pay ${amountText} (${methodLabel})`,
    },
  };
}
