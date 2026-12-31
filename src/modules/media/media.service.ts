import { AppError } from '../../common/errors/AppError';
import {
  createSignedUploadParams,
  destroyCloudinaryAsset,
  type MediaEntityFolder,
} from '../../config/cloudinary';
import { env } from '../../config/env';

export const mediaService = {
  getSignedUpload(shopId: string, entity: MediaEntityFolder) {
    return createSignedUploadParams({ shopId, entity });
  },

  async deleteShopAsset(shopId: string, publicId: string) {
    const requiredPrefix = `${env.CLOUDINARY_BASE_FOLDER}/${shopId}/`;
    if (!publicId.startsWith(requiredPrefix)) {
      throw AppError.forbidden('অন্য দোকানের ফাইল মোছার অনুমতি নেই');
    }
    await destroyCloudinaryAsset(publicId);
  },
};
