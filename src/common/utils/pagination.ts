import { z } from 'zod';

import { normalizeDigitsToEnglish } from './digits';

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  search: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((v) => (v ? normalizeDigitsToEnglish(v) : undefined)),
});

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number
) {
  return {
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  } as const;
}
