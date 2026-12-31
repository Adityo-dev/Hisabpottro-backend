import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { validateBody, validateQuery } from '../../common/middleware/validate';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { cashbookController } from './cashbook.controller';
import { createCashbookEntrySchema } from './cashbook.schema';

const router = Router();
router.use(authenticate, requirePermission('cashbook.manage'));

router.get('/', validateQuery(paginationQuerySchema), cashbookController.list);
router.post(
  '/',
  validateBody(createCashbookEntrySchema),
  cashbookController.create
);

export const cashbookRouter = router;
