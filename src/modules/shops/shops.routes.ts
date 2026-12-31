import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission, requireRoles } from '../../common/middleware/authorize';
import { validateBody, validateQuery } from '../../common/middleware/validate';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { shopsController } from './shops.controller';
import { updateShopSchema, updateShopSettingsSchema } from './shops.schema';

const router = Router();
router.use(authenticate);

router.get('/', shopsController.getShop);
router.patch(
  '/',
  requirePermission('settings.manage'),
  validateBody(updateShopSchema),
  shopsController.updateShop
);
router.patch(
  '/settings',
  requirePermission('settings.manage'),
  validateBody(updateShopSettingsSchema),
  shopsController.updateSettings
);
router.get(
  '/audit-logs',
  requireRoles('owner', 'admin'),
  validateQuery(paginationQuerySchema),
  shopsController.listAuditLogs
);

export const shopsRouter = router;
