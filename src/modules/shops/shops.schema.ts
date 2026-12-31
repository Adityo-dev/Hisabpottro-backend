import { z } from 'zod';

import { phoneSchema } from '../../common/utils/digits';
import { isTrustedCloudinaryUrl } from '../../config/cloudinary';

export const updateShopSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    businessType: z.string().trim().min(2).max(120).optional(),
    phone: phoneSchema.optional(),
    address: z.string().trim().min(2).max(300).optional(),
    logoUrl: z
      .string()
      .url()
      .max(500)
      .refine(isTrustedCloudinaryUrl, {
        error: () => 'শুধুমাত্র অনুমোদিত Cloudinary ইমেজ URL গ্রহণযোগ্য',
      })
      .nullable()
      .optional(),
    logoPublicId: z.string().trim().max(255).nullable().optional(),
  })
  .strict();

export const updateShopSettingsSchema = z
  .object({
    allowNegativeStock: z.boolean().optional(),
    defaultTaxPercent: z.number().min(0).max(50).optional(),
    roundToTaka: z.boolean().optional(),
    receiptWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
    voiceAssistantEnabled: z.boolean().optional(),
    appLocale: z.enum(['bn', 'en']).optional(),
    receiptLocale: z.enum(['bn', 'en']).optional(),
  })
  .strict();

export type UpdateShopInput = z.infer<typeof updateShopSchema>;
export type UpdateShopSettingsInput = z.infer<typeof updateShopSettingsSchema>;
