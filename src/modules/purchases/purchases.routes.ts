import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../../common/middleware/validate';
import { uuidParamSchema } from '../../common/utils/digits';
import { purchasesController } from './purchases.controller';
import {
  createPurchaseSchema,
  payPurchaseDueSchema,
  purchaseReturnSchema,
  purchasesQuerySchema,
} from './purchases.schema';

const router = Router();
router.use(authenticate);

router.get('/', validateQuery(purchasesQuerySchema), purchasesController.list);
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
router.post(
  '/:id/payments',
  requirePermission('purchases.manage'),
  validateParams(uuidParamSchema),
  validateBody(payPurchaseDueSchema),
  purchasesController.payDue
);
router.post(
  '/:id/return',
  requirePermission('purchases.manage'),
  validateParams(uuidParamSchema),
  validateBody(purchaseReturnSchema),
  purchasesController.returnPurchase
);

export const purchasesRouter = router;
