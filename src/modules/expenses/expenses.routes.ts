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
import { expensesController } from './expenses.controller';
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  updateExpenseSchema,
} from './expenses.schema';

const router = Router();
router.use(authenticate, requirePermission('expenses.manage'));

router.get('/categories', expensesController.listCategories);
router.post(
  '/categories',
  validateBody(createExpenseCategorySchema),
  expensesController.createCategory
);

router.get('/', validateQuery(paginationQuerySchema), expensesController.list);
router.post('/', validateBody(createExpenseSchema), expensesController.create);
router.patch(
  '/:id',
  validateParams(uuidParamSchema),
  validateBody(updateExpenseSchema),
  expensesController.update
);
router.delete('/:id', validateParams(uuidParamSchema), expensesController.remove);

export const expensesRouter = router;
