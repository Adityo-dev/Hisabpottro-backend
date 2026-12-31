import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type { CreatePurchaseInput } from './purchases.schema';
import { purchasesService } from './purchases.service';

export const purchasesController = {
  async list(req: Request, res: Response) {
    const query = getQuery<{ page: number; limit: number; search?: string }>(res);
    const { items, meta } = await purchasesService.listPurchases(
      req.auth!.shopId,
      query.page,
      query.limit,
      query.search
    );
    sendSuccess(res, items, 200, meta);
  },

  async getById(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await purchasesService.getPurchaseById(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async create(req: Request, res: Response) {
    const input = getBody<CreatePurchaseInput>(res);
    const data = await purchasesService.createPurchase(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },
};
