import { z } from 'zod';

export const uploadSignatureSchema = z
  .object({
    entity: z.enum(['products', 'shops']),
  })
  .strict();

export const deleteAssetSchema = z
  .object({
    publicId: z.string().trim().min(3).max(255),
  })
  .strict();

export type UploadSignatureInput = z.infer<typeof uploadSignatureSchema>;
export type DeleteAssetInput = z.infer<typeof deleteAssetSchema>;
