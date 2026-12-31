import { z } from 'zod';

import { phoneSchema, pinSchema } from '../../common/utils/digits';

export const registerShopSchema = z
  .object({
    shopName: z.string().trim().min(2).max(160),
    businessType: z.string().trim().min(2).max(120),
    shopPhone: phoneSchema,
    address: z.string().trim().min(2).max(300),
    ownerName: z.string().trim().min(2).max(120),
    ownerPhone: phoneSchema,
    password: z.string().trim().min(8, 'পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে').max(72),
    pin: pinSchema,
    deviceInfo: z.string().trim().max(200).optional(),
  })
  .strict();

export const loginPasswordSchema = z
  .object({
    phone: phoneSchema,
    password: z.string().trim().min(4).max(72),
    shopId: z.string().uuid().optional(),
    deviceInfo: z.string().trim().max(200).optional(),
  })
  .strict();

export const loginPinSchema = z
  .object({
    phone: phoneSchema,
    pin: pinSchema,
    shopId: z.string().uuid().optional(),
    deviceInfo: z.string().trim().max(200).optional(),
  })
  .strict();

export const refreshTokenSchema = z
  .object({
    refreshToken: z.string().trim().min(24).max(512),
    deviceInfo: z.string().trim().max(200).optional(),
  })
  .strict();

export const logoutSchema = z
  .object({
    refreshToken: z.string().trim().min(24).max(512).optional(),
    allDevices: z.boolean().optional().default(false),
  })
  .strict();

export const changeCredentialsSchema = z
  .object({
    currentPassword: z.string().trim().min(4).max(72),
    newPassword: z.string().trim().min(8).max(72).optional(),
    newPin: pinSchema.optional(),
  })
  .strict()
  .refine((val) => Boolean(val.newPassword || val.newPin), {
    error: () => 'নতুন পাসওয়ার্ড অথবা নতুন পিন অন্তত একটি দিন',
  });

export type RegisterShopInput = z.infer<typeof registerShopSchema>;
export type LoginPasswordInput = z.infer<typeof loginPasswordSchema>;
export type LoginPinInput = z.infer<typeof loginPinSchema>;
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type ChangeCredentialsInput = z.infer<typeof changeCredentialsSchema>;
