import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { validateBody, validateQuery } from '../../common/middleware/validate';
import { inventoryController } from './inventory.controller';
import {
  stockAdjustmentSchema,
  stockMovementQuerySchema,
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

export const inventoryRouter = router;
