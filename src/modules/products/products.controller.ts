import type { Request, Response } from 'express';

import { getBody, getParams, getQuery } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  BulkArchiveInput,
  BulkPriceUpdateInput,
  CreateBrandInput,
  CreateCategoryInput,
  CreateProductInput,
  CreateVariantInput,
  CsvImportInput,
  ProductQueryInput,
  UpdateBrandInput,
  UpdateCategoryInput,
  UpdateProductInput,
} from './products.schema';
import { productsService } from './products.service';

export const productsController = {
  async listCategories(req: Request, res: Response) {
    const data = await productsService.listCategories(req.auth!.shopId);
    sendSuccess(res, data);
  },

  async createCategory(req: Request, res: Response) {
    const input = getBody<CreateCategoryInput>(res);
    const data = await productsService.createCategory(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },

  async updateCategory(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateCategoryInput>(res);
    const data = await productsService.updateCategory(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data);
  },

  async deleteCategory(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await productsService.deleteCategory(req.auth!.shopId, req.auth!.userId, id);
    sendSuccess(res, { deleted: true });
  },

  async listBrands(req: Request, res: Response) {
    const data = await productsService.listBrands(req.auth!.shopId);
    sendSuccess(res, data);
  },

  async createBrand(req: Request, res: Response) {
    const input = getBody<CreateBrandInput>(res);
    const data = await productsService.createBrand(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },

  async updateBrand(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateBrandInput>(res);
    const data = await productsService.updateBrand(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data);
  },

  async deleteBrand(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await productsService.deleteBrand(req.auth!.shopId, req.auth!.userId, id);
    sendSuccess(res, { deleted: true });
  },

  async listProducts(req: Request, res: Response) {
    const query = getQuery<ProductQueryInput>(res);
    const { items, meta } = await productsService.listProducts(
      req.auth!.shopId,
      query
    );
    sendSuccess(res, items, 200, meta);
  },

  async getProductById(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const data = await productsService.getProductById(req.auth!.shopId, id);
    sendSuccess(res, data);
  },

  async createProduct(req: Request, res: Response) {
    const input = getBody<CreateProductInput>(res);
    const data = await productsService.createProduct(
      req.auth!.shopId,
      req.auth!.userId,
      input,
      req.ip
    );
    sendSuccess(res, data, 201);
  },

  async updateProduct(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<UpdateProductInput>(res);
    const data = await productsService.updateProduct(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input,
      req.ip
    );
    sendSuccess(res, data);
  },

  async deleteProduct(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await productsService.deleteProduct(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      req.ip
    );
    sendSuccess(res, { deleted: true });
  },

  async addVariant(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    const input = getBody<CreateVariantInput>(res);
    const data = await productsService.addVariant(
      req.auth!.shopId,
      req.auth!.userId,
      id,
      input
    );
    sendSuccess(res, data, 201);
  },

  async deleteVariant(req: Request, res: Response) {
    const { id } = getParams<{ id: string }>(res);
    await productsService.deleteVariant(req.auth!.shopId, req.auth!.userId, id);
    sendSuccess(res, { deleted: true });
  },

  async bulkUpdatePrice(req: Request, res: Response) {
    const input = getBody<BulkPriceUpdateInput>(res);
    const data = await productsService.bulkUpdatePrice(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data);
  },

  async bulkArchive(req: Request, res: Response) {
    const input = getBody<BulkArchiveInput>(res);
    const data = await productsService.bulkArchive(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data);
  },

  async importCsv(req: Request, res: Response) {
    const input = getBody<CsvImportInput>(res);
    const data = await productsService.importCsvRows(
      req.auth!.shopId,
      req.auth!.userId,
      input
    );
    sendSuccess(res, data, 201);
  },
};
