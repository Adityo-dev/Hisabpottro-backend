import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  CreatePurchaseInput,
  PayPurchaseDueInput,
  PurchaseReturnInput,
  PurchasesQueryInput,
} from './purchases.schema';
import { purchasesService } from './purchases.service';

export const purchasesController = {
  async list(req: Request, res: Response) {
    const query = getQuery<PurchasesQueryInput>(res);
    const { items, meta } = await purchasesService.listPurchases(
      req.auth!.shopId,
      query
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

  async payDue(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<PayPurchaseDueInput>(res);
    const data = await purchasesService.payPurchaseDue(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async returnPurchase(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<PurchaseReturnInput>(res);
    const data = await purchasesService.returnPurchase(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },
};
