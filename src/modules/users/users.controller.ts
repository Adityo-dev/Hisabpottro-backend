import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type { CreateUserInput, UpdateUserInput } from './users.schema';
import { usersService } from './users.service';

export const usersController = {
  async list(req: Request, res: Response) {
    const query = getQuery<{ page: number; limit: number; search?: string }>(
      res
    );
    const { items, meta } = await usersService.listUsers(
      req.auth!.shopId,
      query.page,
      query.limit,
      query.search
    );
    sendSuccess(res, items, 200, meta);
  },

  async getById(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await usersService.getUserDetail(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async create(req: Request, res: Response) {
    const input = getBody<CreateUserInput>(res);
    const data = await usersService.createUser(
      req.auth!.shopId,
      req.auth!.userId,
      req.auth!.role,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async update(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateUserInput>(res);
    const data = await usersService.updateUser(
      req.auth!.shopId,
      req.auth!.userId,
      req.auth!.role,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },

  async remove(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await usersService.deleteUser(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      req.ip
    );
    sendSuccess(res, { deleted: true });
  },
};
