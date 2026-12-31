import type { Request, Response } from 'express';

import { getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type { PaymentsQueryInput } from './payments.schema';
import { paymentsService } from './payments.service';

export const paymentsController = {
  async overview(req: Request, res: Response) {
    const query = getQuery<PaymentsQueryInput>(res);
    const data = await paymentsService.getPaymentsOverview(
      req.auth!.shopId,
      query
    );
    sendSuccess(res, data);
  },
};
