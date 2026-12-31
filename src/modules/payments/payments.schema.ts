import { z } from 'zod';

export const paymentsQuerySchema = z.object({
  direction: z.enum(['all', 'in', 'out']).default('all'),
  method: z
    .enum(['all', 'cash', 'bkash', 'nagad', 'rocket', 'bank', 'card', 'other'])
    .default('all'),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});

export type PaymentsQueryInput = z.infer<typeof paymentsQuerySchema>;
