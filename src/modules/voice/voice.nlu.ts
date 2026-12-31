import type { PaymentMethod } from '@prisma/client';
import { z } from 'zod';

import { AppError } from '../../common/errors/AppError';
import { getDhakaDateContext } from '../../common/utils/dateRange.utils';
import { normalizeDigitsToEnglish } from '../../common/utils/digits';
import { env } from '../../config/env';
import type { VoiceInterpretResult } from './voice.helpers';
import type { VoiceIntentKind } from './voice.schema';
import {
  inferVoiceIntentFromTools,
  VOICE_TOOL_DECLARATIONS,
  type VoiceToolExecutor,
} from './voice.tools';

export type VoiceDatePreset = 'today' | 'week' | 'month' | 'year' | 'all';

export interface ParsedVoiceIntent {
  readonly recognizedText: string;
  readonly intent: VoiceIntentKind;
  readonly preset: VoiceDatePreset;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly query: string | null;
  readonly amountPaisa: number | null;
  readonly paymentMethod: PaymentMethod;
  readonly title: string | null;
  readonly categoryHint: string | null;
}

export interface ShopVoiceContextHints {
  readonly shopName: string;
  readonly categories: readonly string[];
  readonly customers: readonly string[];
  readonly suppliers: readonly string[];
  readonly products: readonly string[];
}

export type GeminiVoiceOutcome =
  | {
      readonly kind: 'answer';
      readonly result: VoiceInterpretResult;
    }
  | {
      readonly kind: 'parsed';
      readonly parsed: ParsedVoiceIntent;
    };

const MAX_TOOL_ROUNDS = 4;
const MAX_TOOL_CALLS = 10;

const aiFallbackIntentSchema = z.object({
  recognizedText: z.string().trim().max(500).default(''),
  intent: z.enum([
    'today_summary',
    'period_report',
    'top_selling_products',
    'least_selling_products',
    'period_comparison',
    'expense_summary',
    'cashbook_summary',
    'recent_transactions',
    'low_stock',
    'expiry_alert',
    'customer_due',
    'supplier_payable',
    'product_check',
    'create_expense',
    'collect_due',
    'add_customer_due',
    'pay_supplier',
    'general_analytics',
    'unknown',
  ]),
  preset: z
    .enum(['today', 'week', 'month', 'year', 'all'])
    .optional()
    .default('today'),
  startDate: z.string().trim().max(40).nullable().optional(),
  endDate: z.string().trim().max(40).nullable().optional(),
  query: z.string().trim().max(160).nullable().optional(),
  amountTaka: z
    .number()
    .finite()
    .nonnegative()
    .max(20_000_000)
    .nullable()
    .optional(),
  paymentMethod: z
    .enum(['cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'])
    .optional()
    .default('cash'),
  title: z.string().trim().max(180).nullable().optional(),
  categoryHint: z.string().trim().max(120).nullable().optional(),
});

export function detectPaymentMethod(text: string): PaymentMethod {
  const normalized = normalizeDigitsToEnglish(text).toLowerCase();
  if (normalized.includes('বিকাশ') || normalized.includes('bkash')) {
    return 'bkash';
  }
  if (normalized.includes('রকেট') || normalized.includes('rocket')) {
    return 'rocket';
  }
  if (
    normalized.includes('ব্যাংক') ||
    normalized.includes('bank') ||
    normalized.includes('চেকে') ||
    normalized.includes('cheque')
  ) {
    return 'bank';
  }
  if (normalized.includes('কার্ড') || normalized.includes('card')) {
    return 'card';
  }
  if (
    normalized.includes('nagad') ||
    normalized.includes('নগদ অ্যাপ') ||
    normalized.includes('নগদে পাঠ') ||
    normalized.includes('নগদ একাউন্ট') ||
    normalized.includes('নগদ অ্যাকাউন্ট')
  ) {
    return 'nagad';
  }
  if (
    normalized.includes('ক্যাশ') ||
    normalized.includes('নগদ') ||
    normalized.includes('cash')
  ) {
    return 'cash';
  }
  return 'cash';
}

function detectPreset(
  text: string,
  fallback: VoiceDatePreset = 'today'
): VoiceDatePreset {
  const normalized = normalizeDigitsToEnglish(text).toLowerCase();
  if (
    normalized.includes('এখন পর্যন্ত') ||
    normalized.includes('সব মিলিয়ে') ||
    normalized.includes('সব মিলিয়ে') ||
    normalized.includes('সর্বমোট') ||
    normalized.includes('শুরু থেকে') ||
    normalized.includes('all time') ||
    normalized.includes('so far') ||
    normalized.includes('overall') ||
    normalized.includes('ever')
  ) {
    return 'all';
  }
  if (normalized.includes('বছর') || normalized.includes('year')) {
    return 'year';
  }
  if (normalized.includes('মাস') || normalized.includes('month')) {
    return 'month';
  }
  if (normalized.includes('সপ্তাহ') || normalized.includes('week')) {
    return 'week';
  }
  if (normalized.includes('আজ') || normalized.includes('today')) {
    return 'today';
  }
  return fallback;
}

function detectRelativeDates(text: string): {
  readonly startDate: string | null;
  readonly endDate: string | null;
} {
  const normalized = normalizeDigitsToEnglish(text).toLowerCase();
  const dhaka = getDhakaDateContext();

  if (normalized.includes('গতকাল') || normalized.includes('yesterday')) {
    return { startDate: dhaka.yesterday, endDate: dhaka.yesterday };
  }
  if (
    normalized.includes('গত মাস') ||
    normalized.includes('গতমাস') ||
    normalized.includes('last month')
  ) {
    return {
      startDate: dhaka.previousMonthStart,
      endDate: dhaka.previousMonthEnd,
    };
  }
  return { startDate: null, endDate: null };
}

function extractAmountPaisa(normalized: string): number | null {
  const cleaned = normalized.replace(/,/g, '');
  const withUnit = cleaned.match(
    /(\d+(?:\.\d{1,2})?)\s*(?:টাকা|পয়সা|taka|tk|bdt)\b/i
  );
  const rawMatch = withUnit ?? cleaned.match(/\b(\d+(?:\.\d{1,2})?)\b/);
  if (!rawMatch?.[1]) {
    return null;
  }
  const amountTaka = Number(rawMatch[1]);
  if (!Number.isFinite(amountTaka) || amountTaka <= 0 || amountTaka > 20_000_000) {
    return null;
  }
  return Math.round(amountTaka * 100);
}

function stripNumericAndFillerTokens(text: string): string {
  const enDigits = normalizeDigitsToEnglish(text);
  return enDigits
    .replace(/\d+(?:\.\d{1,2})?/g, ' ')
    .replace(
      /\b(taka|tk|bdt|cash|bkash|nagad|rocket|bank|card|add|record|collect|paid|pay|due|expense|cost|from|to|for|of|by|via|with|please)\b/gi,
      ' '
    )
    .replace(
      /(টাকা|পয়সা|খরচ|বিল|লিখুন|লিখ|যোগ করুন|যোগ|এন্ট্রি|করুন|হিসেবে|ক্যাশে|ক্যাশ|নগদে|নগদ|বিকাশে|বিকাশ|রকেটে|রকেট|ব্যাংকে|ব্যাংক|কার্ডে|কার্ড|থেকে|কাছ থেকে|কাছে|দিয়েছি|দিলাম|পেলাম|আদায়|জমা|পরিশোধ|দোকানের|বাবদ|এর|কে)/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVoiceCommandDeterministic(
  rawText: string,
  locale: 'bn' | 'en'
): ParsedVoiceIntent {
  const recognizedText = rawText.trim();
  const normalized = normalizeDigitsToEnglish(recognizedText).toLowerCase();
  const paymentMethod = detectPaymentMethod(recognizedText);
  const preset = detectPreset(recognizedText);
  const { startDate, endDate } = detectRelativeDates(recognizedText);
  const amountPaisa = extractAmountPaisa(normalized);

  if (!recognizedText) {
    return {
      recognizedText: '',
      intent: 'unknown',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  const hasCustomerCue =
    normalized.includes('কাস্টমার') ||
    normalized.includes('ক্রেতা') ||
    normalized.includes('বাকি') ||
    normalized.includes('পাওনা') ||
    normalized.includes('customer') ||
    normalized.includes('due');
  const hasSupplierCue =
    normalized.includes('সাপ্লায়ার') ||
    normalized.includes('সাপ্লায়ার') ||
    normalized.includes('ডিলার') ||
    normalized.includes('মহাজন') ||
    normalized.includes('পাওনাদার') ||
    normalized.includes('দেনা') ||
    normalized.includes('supplier') ||
    normalized.includes('vendor') ||
    normalized.includes('payable');
  const hasCollectCue =
    normalized.includes('আদায়') ||
    normalized.includes('আদায়') ||
    normalized.includes('পেলাম') ||
    normalized.includes('জমা') ||
    normalized.includes('দিয়েছে') ||
    normalized.includes('দিয়েছে') ||
    normalized.includes('দিল') ||
    normalized.includes('collect') ||
    normalized.includes('received');
  const hasPayCue =
    normalized.includes('পরিশোধ') ||
    normalized.includes('দিলাম') ||
    normalized.includes('দিয়েছি') ||
    normalized.includes('দিয়েছি') ||
    normalized.includes('pay');
  const hasAddDueCue =
    normalized.includes('বাকি দিলাম') ||
    normalized.includes('বাকি নিল') ||
    normalized.includes('খাতায় তোল') ||
    normalized.includes('খাতায় লিখ') ||
    normalized.includes('খাতায় তোল') ||
    normalized.includes('খাতায় লিখ') ||
    normalized.includes('add due');
  const hasExpenseCue =
    normalized.includes('খরচ') ||
    normalized.includes('ব্যয়') ||
    normalized.includes('বিল') ||
    normalized.includes('ভাড়া') ||
    normalized.includes('ভাড়া') ||
    normalized.includes('বেতন') ||
    normalized.includes('নাস্তা') ||
    normalized.includes('expense') ||
    normalized.includes('spend') ||
    normalized.includes('bill') ||
    normalized.includes('rent');

  // 1. Write intents with amounts
  if (amountPaisa && amountPaisa > 0) {
    if (
      hasSupplierCue &&
      (hasPayCue ||
        normalized.includes('টাকা') ||
        normalized.includes('tk') ||
        normalized.includes('taka'))
    ) {
      const partyQuery = stripNumericAndFillerTokens(
        recognizedText.replace(
          /(সাপ্লায়ারকে|সাপ্লায়ারকে|সাপ্লায়ার|সাপ্লায়ার|ডিলারকে|ডিলার|মহাজনকে|মহাজন|দেনা|supplier|vendor)/gi,
          ' '
        )
      );
      return {
        recognizedText,
        intent: 'pay_supplier',
        preset,
        startDate: null,
        endDate: null,
        query: partyQuery || null,
        amountPaisa,
        paymentMethod,
        title: null,
        categoryHint: null,
      };
    }

    if (hasAddDueCue && hasCustomerCue) {
      const partyQuery = stripNumericAndFillerTokens(
        recognizedText.replace(
          /(কাস্টমারকে|কাস্টমারের|কাস্টমার|ক্রেতার|ক্রেতা|খাতায়|খাতায়|তোল|বাকি নিল|নিল|customer)/gi,
          ' '
        )
      );
      return {
        recognizedText,
        intent: 'add_customer_due',
        preset,
        startDate: null,
        endDate: null,
        query: partyQuery || null,
        amountPaisa,
        paymentMethod: 'cash',
        title: null,
        categoryHint: null,
      };
    }

    if (hasCustomerCue && (hasCollectCue || hasPayCue)) {
      const partyQuery = stripNumericAndFillerTokens(
        recognizedText.replace(
          /(কাস্টমারের|কাস্টমার|ক্রেতার|ক্রেতা|বাকি|পাওনা|থেকে|কাছ থেকে|customer|due)/gi,
          ' '
        )
      );
      return {
        recognizedText,
        intent: 'collect_due',
        preset,
        startDate: null,
        endDate: null,
        query: partyQuery || null,
        amountPaisa,
        paymentMethod,
        title: null,
        categoryHint: null,
      };
    }

    if (
      hasExpenseCue ||
      normalized.includes('লিখ') ||
      normalized.includes('record') ||
      normalized.includes('add')
    ) {
      const title =
        stripNumericAndFillerTokens(recognizedText) ||
        (locale === 'bn'
          ? 'দৈনিক খরচ (ভয়েস এন্ট্রি)'
          : 'Daily Expense (Voice Entry)');
      return {
        recognizedText,
        intent: 'create_expense',
        preset,
        startDate: null,
        endDate: null,
        query: null,
        amountPaisa,
        paymentMethod,
        title,
        categoryHint: title,
      };
    }
  }

  // 2. Read intents
  const hasLeastCue =
    normalized.includes('কম বিক্রি') ||
    normalized.includes('সবচেয়ে কম') ||
    normalized.includes('সবচেয়ে কম') ||
    normalized.includes('কম সেল') ||
    normalized.includes('চলেনি') ||
    normalized.includes('বিক্রি হয়নি') ||
    normalized.includes('বিক্রি হয়নি') ||
    normalized.includes('সর্বনিম্ন') ||
    normalized.includes('least sell') ||
    normalized.includes('lowest sell') ||
    normalized.includes('slow moving') ||
    normalized.includes('worst sell');

  if (
    hasLeastCue &&
    (normalized.includes('পণ্য') ||
      normalized.includes('প্রোডাক্ট') ||
      normalized.includes('প্রডাক্ট') ||
      normalized.includes('মাল') ||
      normalized.includes('বিক্রি') ||
      normalized.includes('সেল') ||
      normalized.includes('product') ||
      normalized.includes('item') ||
      normalized.includes('sell') ||
      normalized.includes('sold'))
  ) {
    return {
      recognizedText,
      intent: 'least_selling_products',
      preset: detectPreset(recognizedText, 'month'),
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    (normalized.includes('বেশি') ||
      normalized.includes('সেরা') ||
      normalized.includes('শীর্ষ') ||
      normalized.includes('সর্বোচ্চ') ||
      normalized.includes('টপ') ||
      normalized.includes('best') ||
      normalized.includes('top') ||
      normalized.includes('most')) &&
    (normalized.includes('পণ্য') ||
      normalized.includes('প্রোডাক্ট') ||
      normalized.includes('প্রডাক্ট') ||
      normalized.includes('মাল') ||
      normalized.includes('বিক্রি') ||
      normalized.includes('সেল') ||
      normalized.includes('product') ||
      normalized.includes('item') ||
      normalized.includes('sell') ||
      normalized.includes('sold'))
  ) {
    return {
      recognizedText,
      intent: 'top_selling_products',
      preset: detectPreset(recognizedText, 'all'),
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    normalized.includes('মেয়াদ') ||
    normalized.includes('মেয়াদ') ||
    normalized.includes('এক্সপায়ার') ||
    normalized.includes('expir')
  ) {
    return {
      recognizedText,
      intent: 'expiry_alert',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    normalized.includes('কম স্টক') ||
    normalized.includes('স্টক শেষ') ||
    normalized.includes('শর্ট') ||
    normalized.includes('low stock') ||
    normalized.includes('out of stock') ||
    normalized.includes('shortage')
  ) {
    return {
      recognizedText,
      intent: 'low_stock',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    (normalized.includes('তুলনা') ||
      normalized.includes('কম্পেয়ার') ||
      normalized.includes('কমপেয়ার') ||
      normalized.includes('compare') ||
      normalized.includes('versus')) &&
    (normalized.includes('বিক্রি') ||
      normalized.includes('লাভ') ||
      normalized.includes('খরচ') ||
      normalized.includes('মাস') ||
      normalized.includes('sales') ||
      normalized.includes('profit') ||
      normalized.includes('month'))
  ) {
    return {
      recognizedText,
      intent: 'period_comparison',
      preset: 'month',
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    (normalized.includes('খরচ') ||
      normalized.includes('ব্যয়') ||
      normalized.includes('expense')) &&
    !amountPaisa
  ) {
    return {
      recognizedText,
      intent: 'expense_summary',
      preset: detectPreset(recognizedText, 'month'),
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (hasSupplierCue) {
    const query = stripNumericAndFillerTokens(
      recognizedText.replace(
        /(সাপ্লায়ারের|সাপ্লায়ারের|সাপ্লায়ার|সাপ্লায়ার|ডিলারের|ডিলার|মহাজনের|মহাজন|দেনা|পাওনা|কত|আছে|কার|কোন|টাকা|মোট|দেখাও|বলো|supplier|vendor|payable|due|how|much|total|which)/gi,
        ' '
      )
    );
    return {
      recognizedText,
      intent: 'supplier_payable',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: query.length >= 2 ? query : null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (hasCustomerCue) {
    const query = stripNumericAndFillerTokens(
      recognizedText.replace(
        /(কাস্টমারের|কাস্টমার|বাকি|পাওনা|বেশি|কার|কোন|সর্বোচ্চ|কত|আছে|টাকা|মোট|দেখাও|বলো|customer|receivable|due|pending|top|which|who|has|how|much|total)/gi,
        ' '
      )
    );
    return {
      recognizedText,
      intent: 'customer_due',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: query.length >= 2 ? query : null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  const hasSalesOrProfitCue =
    normalized.includes('বিক্রি') ||
    normalized.includes('সেল') ||
    normalized.includes('লাভ') ||
    normalized.includes('sale') ||
    normalized.includes('profit') ||
    normalized.includes('revenue');

  if (
    !hasSalesOrProfitCue &&
    (normalized.includes('ক্যাশবুক') ||
      normalized.includes('ক্যাশ') ||
      normalized.includes('বিকাশ') ||
      normalized.includes('নগদ') ||
      normalized.includes('রকেট') ||
      normalized.includes('ব্যাংক') ||
      normalized.includes('ব্যালেন্স') ||
      normalized.includes('cashbook') ||
      normalized.includes('cash balance') ||
      normalized.includes('bkash') ||
      normalized.includes('nagad') ||
      normalized.includes('balance'))
  ) {
    return {
      recognizedText,
      intent: 'cashbook_summary',
      preset,
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  if (
    normalized.includes('আজকের') ||
    hasSalesOrProfitCue ||
    normalized.includes('today') ||
    startDate !== null
  ) {
    const intent: VoiceIntentKind =
      preset === 'today' && !startDate ? 'today_summary' : 'period_report';
    return {
      recognizedText,
      intent,
      preset,
      startDate,
      endDate,
      query: null,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  const productQuery = recognizedText
    .replace(
      /(দাম|মূল্য|রেট|স্টক|মজুদ|কত|কয়টা|আছে|কি|এর|পণ্য|দেখাও|বলো|price|stock|check|how|many|much|and|for|of|\?)/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (productQuery.length >= 2) {
    return {
      recognizedText,
      intent: 'product_check',
      preset: 'today',
      startDate: null,
      endDate: null,
      query: productQuery,
      amountPaisa: null,
      paymentMethod: 'cash',
      title: null,
      categoryHint: null,
    };
  }

  return {
    recognizedText,
    intent: 'unknown',
    preset: 'today',
    startDate: null,
    endDate: null,
    query: null,
    amountPaisa: null,
    paymentMethod: 'cash',
    title: null,
    categoryHint: null,
  };
}

function mapMimeForGemini(mimeType: string): string {
  if (mimeType === 'audio/m4a' || mimeType === 'audio/x-m4a') {
    return 'audio/mp4';
  }
  if (mimeType === 'audio/wave') {
    return 'audio/wav';
  }
  if (mimeType === 'audio/mp3') {
    return 'audio/mpeg';
  }
  return mimeType;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  [key: string]: unknown;
}

interface GeminiContent {
  role?: string;
  parts?: GeminiPart[];
}

function parseTranscriptAndReply(
  rawText: string,
  fallbackTranscript: string
): { readonly recognizedText: string; readonly replyText: string } {
  const cleaned = rawText.trim();
  const match = cleaned.match(
    /TRANSCRIPT\s*:\s*(.+?)\r?\n+REPLY\s*:\s*([\s\S]+)$/i
  );
  if (match?.[1] && match[2]) {
    return {
      recognizedText: match[1].trim(),
      replyText: match[2].trim(),
    };
  }
  return {
    recognizedText: fallbackTranscript,
    replyText: cleaned,
  };
}

async function runLegacyJsonParse(params: {
  readonly model: string;
  readonly systemInstruction: string;
  readonly userParts: readonly Record<string, unknown>[];
  readonly fallbackText?: string;
}): Promise<ParsedVoiceIntent | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY!,
      },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemInstruction }] },
        contents: [{ role: 'user', parts: params.userParts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) return null;
    const payload = (await response.json()) as {
      candidates?: Array<{ content?: GeminiContent }>;
    };
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const rawJsonText =
      parts.find((p) => !p.thought && typeof p.text === 'string')?.text ??
      parts[0]?.text;
    if (!rawJsonText) return null;

    const unwrapped = rawJsonText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    const validated = aiFallbackIntentSchema.safeParse(JSON.parse(unwrapped));
    if (!validated.success) return null;

    const data = validated.data;
    return {
      recognizedText:
        data.recognizedText || params.fallbackText?.trim() || '(অডিও কমান্ড)',
      intent: data.intent,
      preset: data.preset,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      query: data.query ?? null,
      amountPaisa:
        data.amountTaka !== null &&
        data.amountTaka !== undefined &&
        data.amountTaka > 0
          ? Math.round(data.amountTaka * 100)
          : null,
      paymentMethod: data.paymentMethod,
      title: data.title ?? null,
      categoryHint: data.categoryHint ?? null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ConversationTurn {
  readonly role: 'user' | 'model';
  readonly text: string;
}

export async function interpretWithGemini(params: {
  readonly text?: string;
  readonly audioBase64?: string;
  readonly mimeType?: string;
  readonly locale: 'bn' | 'en';
  readonly context: ShopVoiceContextHints;
  readonly recentTurns?: readonly ConversationTurn[];
  readonly executeTool?: VoiceToolExecutor;
}): Promise<GeminiVoiceOutcome | null> {
  if (!env.GEMINI_API_KEY) {
    return null;
  }

  const dhaka = getDhakaDateContext();
  const isAudioOnly = Boolean(params.audioBase64 && !params.text?.trim());
  const replyLangLabel = params.locale === 'bn' ? 'Bengali' : 'English';

  const baseSystemLines = [
    'You are the intelligent accounting assistant for HisabPottro, a Bangladeshi retail shop ERP app.',
    `Active shop: "${params.context.shopName}", preferred reply language: ${replyLangLabel}.`,
    `Asia/Dhaka calendar reference -> Today: ${dhaka.today}, Yesterday: ${dhaka.yesterday}, This week starts (Saturday): ${dhaka.weekStart}, This month starts: ${dhaka.currentMonthStart}, Last month range: ${dhaka.previousMonthStart} to ${dhaka.previousMonthEnd}, Current year: ${dhaka.currentYear}.`,
    `Shop expense categories: [${params.context.categories.slice(0, 20).join(', ')}]`,
    `Known customers: [${params.context.customers.slice(0, 35).join(', ')}]`,
    `Known suppliers: [${params.context.suppliers.slice(0, 35).join(', ')}]`,
    `Sample products: [${params.context.products.slice(0, 45).join(', ')}]`,
  ];

  const userParts: Array<Record<string, unknown>> = [];
  if (params.audioBase64 && params.mimeType) {
    userParts.push({
      inlineData: {
        mimeType: mapMimeForGemini(params.mimeType),
        data: params.audioBase64,
      },
    });
  }
  userParts.push({
    text: params.text?.trim()
      ? params.text.trim()
      : 'Listen to the Bengali, Banglish, or English audio and help the shopkeeper.',
  });

  const modelCandidates = Array.from(
    new Set([
      env.GEMINI_VOICE_MODEL,
      'gemini-3.5-flash-lite',
      'gemini-flash-latest',
    ])
  );

  // If no tool executor was provided, fall back cleanly to structured single-shot classification.
  if (!params.executeTool) {
    const legacyInstruction = [
      ...baseSystemLines,
      'Classify into JSON: { recognizedText, intent, preset, startDate, endDate, query, amountTaka, paymentMethod, title, categoryHint }.',
    ].join('\n');
    for (const model of modelCandidates) {
      const parsed = await runLegacyJsonParse({
        model,
        systemInstruction: legacyInstruction,
        userParts,
        fallbackText: params.text,
      });
      if (parsed) {
        return { kind: 'parsed', parsed };
      }
    }
    return null;
  }

  const agentInstruction = [
    ...baseSystemLines,
    'Use the provided tools to look up real numbers for ANY question about sales, profit, purchases, top or least selling products, comparisons between two periods, expenses, cash/bKash/Nagad/bank balances, inventory/stock/expiry, customers/dues, suppliers/payables, or invoices.',
    'For compound or multi-part questions (for example, least selling items AND expenses for a custom date range like 1st to 15th of last month), call MULTIPLE tools together or sequentially before answering.',
    'NEVER invent, guess, or alter numbers, dates, product names, customer names, or amounts. Quote ONLY values returned by tools.',
    'When reporting Taka amounts or quantities, copy the preformatted takaText/qty strings returned by the tools accurately.',
    'For write requests (record expense, collect customer due, add customer due, pay supplier), call `propose_shop_action` — NEVER claim a write succeeded on its own.',
    'Always pass paymentMethod="cash" for Bengali "নগদ টাকা / ক্যাশ"; only use "nagad" for Nagad mobile wallet ("নগদ অ্যাপ / nagad").',
    'Speak like a warm, helpful Bangladeshi shop manager talking to the owner on the phone: natural everyday Bengali/English, easy to understand for everyone including non-technical shopkeepers. NEVER mention database, API, SQL, JSON, or technical errors.',
    isAudioOnly
      ? 'Because the input is audio, if replying directly without propose_shop_action, format your final output strictly as:\nTRANSCRIPT: <exact transcription of user speech>\nREPLY: <clear natural response in plain spoken sentences without markdown symbols>'
      : 'Write your final reply in concise, warm, everyday plain sentences without markdown (no **, *, #, or bullet symbols) so text-to-speech reads it like a friendly human.',
    'If the audio is silence/unintelligible noise or completely unrelated to running the shop (e.g., weather, politics), politely explain what you can help with in everyday shopkeeper language.',
  ].join('\n');

  const priorContents: GeminiContent[] = (params.recentTurns ?? []).map(
    (turn) => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })
  );

  for (const model of modelCandidates) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const contents: GeminiContent[] = [
      ...priorContents,
      { role: 'user', parts: userParts },
    ];
    const calledIntents: VoiceIntentKind[] = [];
    let totalCalls = 0;
    let modelRetryableFailure = false;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 22_000);
      let responsePayload: {
        candidates?: Array<{ content?: GeminiContent }>;
      } | null = null;

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY,
          },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: agentInstruction }] },
            contents,
            tools: [{ functionDeclarations: VOICE_TOOL_DECLARATIONS }],
            generationConfig: {
              temperature: 0.1,
            },
          }),
        });

        if (!response.ok) {
          if (
            round === 0 &&
            (response.status === 404 ||
              response.status === 429 ||
              response.status === 503)
          ) {
            modelRetryableFailure = true;
          }
          break;
        }

        responsePayload = (await response.json()) as {
          candidates?: Array<{ content?: GeminiContent }>;
        };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        if (round === 0) {
          modelRetryableFailure = true;
        }
        break;
      } finally {
        clearTimeout(timer);
      }

      const modelContent = responsePayload?.candidates?.[0]?.content;
      const parts = modelContent?.parts ?? [];
      if (parts.length === 0) {
        break;
      }

      const functionCalls = parts.filter((p) => Boolean(p.functionCall?.name));
      if (functionCalls.length === 0) {
        const rawText = parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text!)
          .join('\n')
          .trim();
        if (!rawText) {
          break;
        }

        const parsedText = isAudioOnly
          ? parseTranscriptAndReply(rawText, '(অডিও কমান্ড)')
          : {
              recognizedText: params.text?.trim() || '(ভয়েস কমান্ড)',
              replyText: rawText,
            };

        return {
          kind: 'answer',
          result: {
            intent: inferVoiceIntentFromTools(calledIntents),
            recognizedText: parsedText.recognizedText,
            replyText: parsedText.replyText,
            source: 'gemini',
            pendingAction: null,
          },
        };
      }

      if (totalCalls + functionCalls.length > MAX_TOOL_CALLS) {
        break;
      }
      totalCalls += functionCalls.length;

      // Preserve exact model parts (including any thoughtSignature) for multi-turn tool responses.
      contents.push({
        role: modelContent?.role ?? 'model',
        parts,
      });

      const recognizedHint = params.text?.trim() || '(অডিও কমান্ড)';
      const outcomes = await Promise.all(
        functionCalls.map(async (part) => {
          const call = part.functionCall!;
          const outcome = await params.executeTool!(
            call.name,
            call.args ?? {},
            recognizedHint
          );
          return { name: call.name, outcome };
        })
      );

      for (const item of outcomes) {
        if (item.outcome.terminalResult) {
          return {
            kind: 'answer',
            result: item.outcome.terminalResult,
          };
        }
        calledIntents.push(item.outcome.intentHint);
      }

      contents.push({
        role: 'user',
        parts: outcomes.map((item) => ({
          functionResponse: {
            name: item.name,
            response: { result: item.outcome.result },
          },
        })),
      });
    }

    if (modelRetryableFailure) {
      continue;
    }
  }

  return null;
}
