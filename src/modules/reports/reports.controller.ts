import type { Request, Response } from 'express';

import { getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  DashboardQueryInput,
  ProfitLossQueryInput,
  ReportsOverviewQueryInput,
} from './reports.schema';
import { reportsService } from './reports.service';

export const reportsController = {
  async dashboard(req: Request, res: Response): Promise<void> {
    const query = getQuery<DashboardQueryInput>(res);
    const data = await reportsService.getDashboardSummary(
      req.auth!.shopId,
      query.preset
    );
    sendSuccess(res, data);
  },

  async overview(req: Request, res: Response): Promise<void> {
    const query = getQuery<ReportsOverviewQueryInput>(res);
    const data = await reportsService.getReportsOverview(
      req.auth!.shopId,
      query.preset
    );
    sendSuccess(res, data);
  },

  async profitLoss(req: Request, res: Response): Promise<void> {
    const query = getQuery<ProfitLossQueryInput>(res);
    const data = await reportsService.getProfitLoss(req.auth!.shopId, query);
    sendSuccess(res, data);
  },
};
