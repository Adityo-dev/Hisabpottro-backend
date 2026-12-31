import type { Request, Response } from 'express';

import { getBody, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  CashbookQueryInput,
  CreateCashbookEntryInput,
} from './cashbook.schema';
import { cashbookService } from './cashbook.service';

export const cashbookController = {
  async list(req: Request, res: Response) {
    const query = getQuery<CashbookQueryInput>(res);
    const { items, meta, ...summary } =
      await cashbookService.getSummaryAndEntries(req.auth!.shopId, query);
    sendSuccess(res, { ...summary, entries: items }, 200, meta);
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
