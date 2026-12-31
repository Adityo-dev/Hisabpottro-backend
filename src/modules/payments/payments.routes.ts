import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { validateQuery } from '../../common/middleware/validate';
import { paymentsController } from './payments.controller';
import { paymentsQuerySchema } from './payments.schema';

const router = Router();
router.use(authenticate);

router.get('/', validateQuery(paymentsQuerySchema), paymentsController.overview);

export const paymentsRouter = router;
