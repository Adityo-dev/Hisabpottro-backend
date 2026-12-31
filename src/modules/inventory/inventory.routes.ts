import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { validateBody, validateQuery } from '../../common/middleware/validate';
import { inventoryController } from './inventory.controller';
import {
  stockAdjustmentSchema,
  stockMovementQuerySchema,
  stockTransferSchema,
} from './inventory.schema';

const router = Router();
router.use(authenticate);

router.get('/', inventoryController.summary);
router.get(
  '/movements',
  validateQuery(stockMovementQuerySchema),
  inventoryController.movements
);
router.post(
  '/adjustments',
  requirePermission('inventory.adjust'),
  validateBody(stockAdjustmentSchema),
  inventoryController.adjust
);
router.post(
  '/transfers',
  requirePermission('inventory.adjust'),
  validateBody(stockTransferSchema),
  inventoryController.transfer
);

export const inventoryRouter = router;
