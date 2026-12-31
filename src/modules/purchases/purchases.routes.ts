import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../../common/middleware/validate';
import { uuidParamSchema } from '../../common/utils/digits';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { purchasesController } from './purchases.controller';
import { createPurchaseSchema } from './purchases.schema';

const router = Router();
router.use(authenticate);

router.get('/', validateQuery(paginationQuerySchema), purchasesController.list);
router.get(
  '/:id',
  validateParams(uuidParamSchema),
  purchasesController.getById
);
router.post(
  '/',
  requirePermission('purchases.manage'),
  validateBody(createPurchaseSchema),
  purchasesController.create
);

export const purchasesRouter = router;
