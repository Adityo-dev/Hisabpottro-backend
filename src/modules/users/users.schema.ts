import { z } from 'zod';

import { phoneSchema, pinSchema } from '../../common/utils/digits';

export const createUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    phone: phoneSchema,
    role: z.enum(['owner', 'admin', 'manager', 'cashier', 'staff']),
    password: z.string().trim().min(8).max(72),
    pin: pinSchema,
  })
  .strict();

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: phoneSchema.optional(),
    role: z.enum(['owner', 'admin', 'manager', 'cashier', 'staff']).optional(),
    isActive: z.boolean().optional(),
    password: z.string().trim().min(8).max(72).optional(),
    pin: pinSchema.optional(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
