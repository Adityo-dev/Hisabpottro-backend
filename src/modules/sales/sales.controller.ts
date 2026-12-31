import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  CollectSalePaymentInput,
  CreateSaleInput,
  SaleReturnInput,
  SalesQueryInput,
} from './sales.schema';
import { salesService } from './sales.service';

export const salesController = {
  async list(req: Request, res: Response) {
    const query = getQuery<SalesQueryInput>(res);
    const { items, meta } = await salesService.listSales(req.auth!.shopId, query);
    sendSuccess(res, items, 200, meta);
  },

  async getById(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await salesService.getSaleById(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async create(req: Request, res: Response) {
    const input = getBody<CreateSaleInput>(res);
    const data = await salesService.createSale(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async collectPayment(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<CollectSalePaymentInput>(res);
    const data = await salesService.collectSalePayment(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async returnSale(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<SaleReturnInput>(res);
    const data = await salesService.returnSale(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },
};
