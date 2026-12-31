import { destroyCloudinaryAsset } from '../../config/cloudinary';
import { env } from '../../config/env';

export function envPrefixGuard(shopId: string, publicId: string): boolean {
  return publicId.startsWith(`${env.CLOUDINARY_BASE_FOLDER}/${shopId}/`);
}

export { destroyCloudinaryAsset };
