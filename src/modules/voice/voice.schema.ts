import { z } from 'zod';

import { positivePaisaSchema } from '../../common/utils/digits';
import { paymentMethodSchema } from '../parties/parties.schema';

export const VOICE_INTENTS = [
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
] as const;

export const ALLOWED_AUDIO_MIME_TYPES = [
  'audio/webm',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/wave',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
] as const;

export function normalizeAudioMimeType(raw: string): string {
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function stripBase64DataUrlPrefix(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf('base64,');
  if (trimmed.startsWith('data:') && commaIdx !== -1) {
    return trimmed.slice(commaIdx + 'base64,'.length).replace(/\s+/g, '');
  }
  return trimmed.replace(/\s+/g, '');
}

const sanitizedAudioMimeSchema = z
  .string()
  .trim()
  .max(120)
  .transform(normalizeAudioMimeType)
  .refine(
    (val): val is (typeof ALLOWED_AUDIO_MIME_TYPES)[number] =>
      (ALLOWED_AUDIO_MIME_TYPES as readonly string[]).includes(val),
    { error: () => 'সমর্থিত অডিও ফরম্যাট নয়' }
  );

const sanitizedBase64Schema = z
  .string()
  .max(4_000_000, { error: () => 'অডিও ফাইল সর্বোচ্চ ৩ এমবি পর্যন্ত গ্রহণযোগ্য' })
  .transform(stripBase64DataUrlPrefix)
  .refine((val) => val.length > 0 && /^[A-Za-z0-9+/=]+$/.test(val), {
    error: () => 'অডিও ডেটা ফরম্যাট সঠিক নয়',
  });

const conversationTurnSchema = z
  .object({
    role: z.enum(['user', 'model']),
    text: z.string().trim().min(1).max(500),
  })
  .strict();

export const interpretVoiceSchema = z
  .object({
    text: z.string().trim().max(500).optional(),
    audioBase64: sanitizedBase64Schema.optional(),
    mimeType: sanitizedAudioMimeSchema.optional(),
    locale: z.enum(['bn', 'en']).default('bn'),
    recentTurns: z.array(conversationTurnSchema).max(6).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasText = Boolean(val.text && val.text.length > 0);
    const hasAudio = Boolean(val.audioBase64);
    if (!hasText && !hasAudio) {
      ctx.addIssue({
        code: 'custom',
        path: ['text'],
        message: 'ভয়েস অডিও অথবা প্রশ্ন টেক্সট দিতে হবে',
      });
    }
    if (hasAudio && !val.mimeType) {
      ctx.addIssue({
        code: 'custom',
        path: ['mimeType'],
        message: 'অডিও পাঠালে mimeType উল্লেখ করা আবশ্যক',
      });
    }
  });

export const executeVoiceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create_expense'),
      categoryId: z.string().uuid(),
      title: z.string().trim().min(1).max(180),
      amountPaisa: positivePaisaSchema,
      paymentMethod: paymentMethodSchema.default('cash'),
      note: z.string().trim().max(300).nullable().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('collect_due'),
      customerId: z.string().uuid(),
      amountPaisa: positivePaisaSchema,
      method: paymentMethodSchema.default('cash'),
      note: z.string().trim().max(300).nullable().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('add_customer_due'),
      customerId: z.string().uuid(),
      amountPaisa: positivePaisaSchema,
      note: z.string().trim().max(300).nullable().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('pay_supplier'),
      supplierId: z.string().uuid(),
      amountPaisa: positivePaisaSchema,
      method: paymentMethodSchema.default('cash'),
      note: z.string().trim().max(300).nullable().optional(),
    })
    .strict(),
]);

export const speakVoiceSchema = z
  .object({
    text: z.string().trim().min(1).max(1200),
    locale: z.enum(['bn', 'en']).default('bn'),
  })
  .strict();

export type VoiceIntentKind = (typeof VOICE_INTENTS)[number];
export type InterpretVoiceInput = z.infer<typeof interpretVoiceSchema>;
export type SpeakVoiceInput = z.infer<typeof speakVoiceSchema>;
export type ExecuteVoiceInput = z.infer<typeof executeVoiceSchema>;
