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
import { usersController } from './users.controller';
import { createUserSchema, updateUserSchema } from './users.schema';

const router = Router();
router.use(authenticate, requirePermission('users.manage'));

router.get('/', validateQuery(paginationQuerySchema), usersController.list);
router.get('/:id', validateParams(uuidParamSchema), usersController.getById);
router.post('/', validateBody(createUserSchema), usersController.create);
router.patch(
  '/:id',
  validateParams(uuidParamSchema),
  validateBody(updateUserSchema),
  usersController.update
);
router.delete('/:id', validateParams(uuidParamSchema), usersController.remove);

export const usersRouter = router;
