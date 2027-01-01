import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { requireIdempotency } from '../../common/middleware/idempotency';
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
  requireIdempotency,
  purchasesController.create
);
router.post(
  '/:id/payments',
  requirePermission('purchases.manage'),
  validateParams(uuidParamSchema),
  validateBody(payPurchaseDueSchema),
  requireIdempotency,
  purchasesController.payDue
);
router.post(
  '/:id/return',
  requirePermission('purchases.manage'),
  validateParams(uuidParamSchema),
  validateBody(purchaseReturnSchema),
  requireIdempotency,
  purchasesController.returnPurchase
);

export const purchasesRouter = router;
