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
import { salesController } from './sales.controller';
import {
  collectSalePaymentSchema,
  createSaleSchema,
  saleReturnSchema,
  salesQuerySchema,
} from './sales.schema';

const router = Router();
router.use(authenticate);

router.get('/', validateQuery(salesQuerySchema), salesController.list);
router.get('/:id', validateParams(uuidParamSchema), salesController.getById);
router.post(
  '/',
  requirePermission('sales.create'),
  validateBody(createSaleSchema),
  requireIdempotency,
  salesController.create
);
router.post(
  '/:id/payments',
  requirePermission('sales.create'),
  validateParams(uuidParamSchema),
  validateBody(collectSalePaymentSchema),
  requireIdempotency,
  salesController.collectPayment
);
router.post(
  '/:id/return',
  requirePermission('sales.return'),
  validateParams(uuidParamSchema),
  validateBody(saleReturnSchema),
  requireIdempotency,
  salesController.returnSale
);

export const salesRouter = router;
