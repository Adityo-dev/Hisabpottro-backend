import type { Request, Response } from 'express';

import { getBody, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type { CreateCashbookEntryInput } from './cashbook.schema';
import { cashbookService } from './cashbook.service';

export const cashbookController = {
  async list(req: Request, res: Response) {
    const query = getQuery<{ page: number; limit: number }>(res);
    const { items, meta, totalCashPaisa, balancesByMethod } =
      await cashbookService.getSummaryAndEntries(
        req.auth!.shopId,
        query.page,
        query.limit
      );
    sendSuccess(res, { totalCashPaisa, balancesByMethod, entries: items }, 200, meta);
  },

  async create(req: Request, res: Response) {
    const input = getBody<CreateCashbookEntryInput>(res);
    const data = await cashbookService.createEntry(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },
};
