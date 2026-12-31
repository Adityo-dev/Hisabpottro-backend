import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  ExpenseCategoriesQueryInput,
  ExpensesOverviewQueryInput,
  ExpensesQueryInput,
  UpdateExpenseInput,
} from './expenses.schema';
import { expensesService } from './expenses.service';

export const expensesController = {
  async listCategories(req: Request, res: Response) {
    const query = getQuery<ExpenseCategoriesQueryInput>(res);
    const data = await expensesService.listCategories(
      req.auth!.shopId,
      query.preset
    );
    sendSuccess(res, data);
  },

  async createCategory(req: Request, res: Response) {
    const input = getBody<CreateExpenseCategoryInput>(res);
    const data = await expensesService.createCategory(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },

  async removeCategory(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await expensesService.deleteCategory(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      req.ip
    );
    sendSuccess(res, { deleted: true });
  },

  async overview(req: Request, res: Response) {
    const query = getQuery<ExpensesOverviewQueryInput>(res);
    const data = await expensesService.getOverview(req.auth!.shopId, query);
    sendSuccess(res, data);
  },

  async list(req: Request, res: Response) {
    const query = getQuery<ExpensesQueryInput>(res);
    const { items, meta } = await expensesService.listExpenses(
      req.auth!.shopId,
      query
    );
    sendSuccess(res, items, 200, meta);
  },

  async create(req: Request, res: Response) {
    const input = getBody<CreateExpenseInput>(res);
    const data = await expensesService.createExpense(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async update(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateExpenseInput>(res);
    const data = await expensesService.updateExpense(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data);
  },

  async remove(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await expensesService.deleteExpense(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      req.ip
    );
    sendSuccess(res, { deleted: true });
  },
};
