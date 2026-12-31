import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { validateBody } from '../../common/middleware/validate';
import { mediaController } from './media.controller';
import { deleteAssetSchema, uploadSignatureSchema } from './media.schema';

const router = Router();
router.use(authenticate);

router.post(
  '/upload-signature',
  validateBody(uploadSignatureSchema),
  mediaController.createUploadSignature
);
router.delete(
  '/asset',
  validateBody(deleteAssetSchema),
  mediaController.deleteAsset
);

export const mediaRouter = router;
