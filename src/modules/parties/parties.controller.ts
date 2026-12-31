import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  CreateCustomerInput,
  CreateSupplierInput,
  CustomerKhataEntryInput,
  CustomerListQuery,
  SupplierListQuery,
  SupplierPaymentInput,
  UpdateCustomerInput,
  UpdateSupplierInput,
} from './parties.schema';
import { partiesService } from './parties.service';

export const partiesController = {
  async listCustomers(req: Request, res: Response) {
    const query = getQuery<CustomerListQuery>(res);
    const { items, meta } = await partiesService.listCustomers(
      req.auth!.shopId,
      query.page,
      query.limit,
      query.search,
      query.dueOnly
    );
    sendSuccess(res, items, 200, meta);
  },

  async getCustomerLedger(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await partiesService.getCustomerLedger(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async createCustomer(req: Request, res: Response) {
    const input = getBody<CreateCustomerInput>(res);
    const data = await partiesService.createCustomer(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },

  async updateCustomer(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateCustomerInput>(res);
    const data = await partiesService.updateCustomer(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data);
  },

  async addCustomerKhata(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<CustomerKhataEntryInput>(res);
    const data = await partiesService.addCustomerKhataEntry(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async listSuppliers(req: Request, res: Response) {
    const query = getQuery<SupplierListQuery>(res);
    const { items, meta } = await partiesService.listSuppliers(
      req.auth!.shopId,
      query.page,
      query.limit,
      query.search,
      query.payableOnly
    );
    sendSuccess(res, items, 200, meta);
  },

  async getSupplierLedger(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await partiesService.getSupplierLedger(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async createSupplier(req: Request, res: Response) {
    const input = getBody<CreateSupplierInput>(res);
    const data = await partiesService.createSupplier(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },

  async updateSupplier(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateSupplierInput>(res);
    const data = await partiesService.updateSupplier(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data);
  },

  async paySupplier(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<SupplierPaymentInput>(res);
    const data = await partiesService.paySupplier(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },
};
