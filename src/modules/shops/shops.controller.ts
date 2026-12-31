import type { Request, Response } from 'express';

import { getBody, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import { shopsService } from './shops.service';
import type { UpdateShopInput, UpdateShopSettingsInput } from './shops.schema';

export const shopsController = {
  async getShop(req: Request, res: Response) {
    const data = await shopsService.getShopDetails(req.auth!.shopId);
    sendSuccess(res, data);
  },

  async updateShop(req: Request, res: Response) {
    const input = getBody<UpdateShopInput>(res);
    const data = await shopsService.updateShop(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },

  async updateSettings(req: Request, res: Response) {
    const input = getBody<UpdateShopSettingsInput>(res);
    const data = await shopsService.updateSettings(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },

  async listAuditLogs(req: Request, res: Response) {
    const query = getQuery<{ page: number; limit: number }>(res);
    const { items, meta } = await shopsService.listAuditLogs(
      req.auth!.shopId,
      query.page,
      query.limit
    );
    sendSuccess(res, items, 200, meta);
  },
};
