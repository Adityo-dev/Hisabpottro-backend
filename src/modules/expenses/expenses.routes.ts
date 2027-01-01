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
import { expensesController } from './expenses.controller';
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  expenseCategoriesQuerySchema,
  expensesOverviewQuerySchema,
  expensesQuerySchema,
  updateExpenseSchema,
} from './expenses.schema';

const router = Router();
router.use(authenticate, requirePermission('expenses.manage'));

router.get(
  '/categories',
  validateQuery(expenseCategoriesQuerySchema),
  expensesController.listCategories
);
router.post(
  '/categories',
  validateBody(createExpenseCategorySchema),
  expensesController.createCategory
);
router.delete(
  '/categories/:id',
  validateParams(uuidParamSchema),
  expensesController.removeCategory
);

router.get(
  '/overview',
  validateQuery(expensesOverviewQuerySchema),
  expensesController.overview
);
router.get('/', validateQuery(expensesQuerySchema), expensesController.list);
router.post(
  '/',
  validateBody(createExpenseSchema),
  requireIdempotency,
  expensesController.create
);
router.patch(
  '/:id',
  validateParams(uuidParamSchema),
  validateBody(updateExpenseSchema),
  expensesController.update
);
router.delete('/:id', validateParams(uuidParamSchema), expensesController.remove);

export const expensesRouter = router;
