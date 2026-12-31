import type { Request, Response } from 'express';

import { getBody, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  StockAdjustmentInput,
  StockMovementQueryInput,
  StockTransferInput,
} from './inventory.schema';
import { inventoryService } from './inventory.service';

export const inventoryController = {
  async summary(req: Request, res: Response) {
    const data = await inventoryService.getSummary(req.auth!.shopId);
    sendSuccess(res, data);
  },

  async movements(req: Request, res: Response) {
    const query = getQuery<StockMovementQueryInput>(res);
    const { items, meta } = await inventoryService.listMovements(
      req.auth!.shopId,
      query
    );
    sendSuccess(res, items, 200, meta);
  },

  async adjust(req: Request, res: Response) {
    const input = getBody<StockAdjustmentInput>(res);
    const data = await inventoryService.adjustStock(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async transfer(req: Request, res: Response) {
    const input = getBody<StockTransferInput>(res);
    const data = await inventoryService.transferStock(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },
};
