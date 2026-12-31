import { z } from 'zod';

const BENGALI_TO_ENGLISH: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function normalizeDigitsToEnglish(value: string): string {
  return value.replace(/[০-৯]/g, (digit) => BENGALI_TO_ENGLISH[digit] ?? digit);
}

export function normalizeBangladeshPhone(raw: string): string {
  const english = normalizeDigitsToEnglish(raw).replace(/[\s\-()]/g, '');
  if (english.startsWith('+880')) {
    return `0${english.slice(4)}`;
  }
  if (english.startsWith('880') && english.length === 13) {
    return `0${english.slice(3)}`;
  }
  return english;
}

export const phoneSchema = z
  .string()
  .trim()
  .transform(normalizeBangladeshPhone)
  .refine((val) => /^01[3-9]\d{8}$/.test(val), {
    error: () => 'সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন (যেমন 01711112233)',
  });

export const pinSchema = z
  .string()
  .trim()
  .transform(normalizeDigitsToEnglish)
  .refine((val) => /^\d{4}$/.test(val), {
    error: () => 'সঠিক ৪ সংখ্যার পিন লিখুন',
  });

export const uuidParamSchema = z.object({
  id: z.string().uuid('সঠিক UUID আইডি নয়'),
});

export const nonNegativePaisaSchema = z.number().int().min(0).max(2_000_000_000);
export const positivePaisaSchema = z.number().int().min(1).max(2_000_000_000);
export const positiveQuantitySchema = z.number().positive().max(1_000_000);
