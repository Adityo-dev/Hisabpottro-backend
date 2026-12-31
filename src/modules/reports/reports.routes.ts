import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { validateQuery } from '../../common/middleware/validate';
import { reportsController } from './reports.controller';
import {
  dashboardQuerySchema,
  profitLossQuerySchema,
  reportsOverviewQuerySchema,
} from './reports.schema';

const router = Router();
router.use(authenticate, requirePermission('reports.view'));

router.get(
  '/dashboard',
  validateQuery(dashboardQuerySchema),
  reportsController.dashboard
);
router.get(
  '/overview',
  validateQuery(reportsOverviewQuerySchema),
  reportsController.overview
);
router.get(
  '/profit-loss',
  validateQuery(profitLossQuerySchema),
  reportsController.profitLoss
);

export const reportsRouter = router;
