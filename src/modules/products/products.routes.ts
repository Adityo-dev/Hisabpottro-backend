import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../../common/middleware/validate';
import { uuidParamSchema } from '../../common/utils/digits';
import { productsController } from './products.controller';
import {
  bulkPriceUpdateSchema,
  createBrandSchema,
  createCategorySchema,
  createProductSchema,
  createVariantSchema,
  csvImportSchema,
  productQuerySchema,
  updateProductSchema,
} from './products.schema';

const router = Router();
router.use(authenticate);

router.get('/categories', productsController.listCategories);
router.post(
  '/categories',
  requirePermission('products.manage'),
  validateBody(createCategorySchema),
  productsController.createCategory
);
router.delete(
  '/categories/:id',
  requirePermission('products.manage'),
  validateParams(uuidParamSchema),
  productsController.deleteCategory
);

router.get('/brands', productsController.listBrands);
router.post(
  '/brands',
  requirePermission('products.manage'),
  validateBody(createBrandSchema),
  productsController.createBrand
);

router.get('/', validateQuery(productQuerySchema), productsController.listProducts);
router.post(
  '/',
  requirePermission('products.manage'),
  validateBody(createProductSchema),
  productsController.createProduct
);
router.post(
  '/bulk-price',
  requirePermission('products.manage'),
  validateBody(bulkPriceUpdateSchema),
  productsController.bulkUpdatePrice
);
router.post(
  '/import-csv',
  requirePermission('products.manage'),
  validateBody(csvImportSchema),
  productsController.importCsv
);

router.get('/:id', validateParams(uuidParamSchema), productsController.getProductById);
router.patch(
  '/:id',
  requirePermission('products.manage'),
  validateParams(uuidParamSchema),
  validateBody(updateProductSchema),
  productsController.updateProduct
);
router.delete(
  '/:id',
  requirePermission('products.manage'),
  validateParams(uuidParamSchema),
  productsController.deleteProduct
);
router.post(
  '/:id/variants',
  requirePermission('products.manage'),
  validateParams(uuidParamSchema),
  validateBody(createVariantSchema),
  productsController.addVariant
);

export const productsRouter = router;
