import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { requireIdempotency } from '../../common/middleware/idempotency';
import { validateBody, validateQuery } from '../../common/middleware/validate';
import { cashbookController } from './cashbook.controller';
import {
  cashbookQuerySchema,
  createCashbookEntrySchema,
} from './cashbook.schema';

const router = Router();
router.use(authenticate, requirePermission('cashbook.manage'));

router.get('/', validateQuery(cashbookQuerySchema), cashbookController.list);
router.post(
  '/',
  validateBody(createCashbookEntrySchema),
  requireIdempotency,
  cashbookController.create
);

export const cashbookRouter = router;
