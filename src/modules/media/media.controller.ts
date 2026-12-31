import type { Request, Response } from 'express';

import { hasPermission } from '../../common/constants/permissions';
import { AppError } from '../../common/errors/AppError';
import { getBody } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type { DeleteAssetInput, UploadSignatureInput } from './media.schema';
import { mediaService } from './media.service';

export const mediaController = {
  createUploadSignature(req: Request, res: Response) {
    const { entity } = getBody<UploadSignatureInput>(res);
    const neededPermission =
      entity === 'shops' ? 'settings.manage' : 'products.manage';
    if (!hasPermission(req.auth?.role, neededPermission)) {
      throw AppError.forbidden();
    }
    const data = mediaService.getSignedUpload(req.auth!.shopId, entity);
    sendSuccess(res, data);
  },

  async deleteAsset(req: Request, res: Response) {
    const { publicId } = getBody<DeleteAssetInput>(res);
    const canManageMedia =
      hasPermission(req.auth?.role, 'products.manage') ||
      hasPermission(req.auth?.role, 'settings.manage');
    if (!canManageMedia) {
      throw AppError.forbidden();
    }
    await mediaService.deleteShopAsset(req.auth!.shopId, publicId);
    sendSuccess(res, { deleted: true });
  },
};
