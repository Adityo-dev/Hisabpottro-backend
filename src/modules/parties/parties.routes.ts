import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requirePermission } from '../../common/middleware/authorize';
import { requireIdempotency } from '../../common/middleware/idempotency';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../../common/middleware/validate';
import { uuidParamSchema } from '../../common/utils/digits';
import { partiesController } from './parties.controller';
import {
  createCustomerSchema,
  createSupplierSchema,
  customerKhataEntrySchema,
  customerListQuerySchema,
  supplierListQuerySchema,
  supplierPaymentSchema,
  updateCustomerSchema,
  updateSupplierSchema,
} from './parties.schema';

const router = Router();
router.use('/customers', authenticate);
router.use('/suppliers', authenticate);

router.get(
  '/customers',
  validateQuery(customerListQuerySchema),
  partiesController.listCustomers
);
router.post(
  '/customers',
  requirePermission('parties.manage'),
  validateBody(createCustomerSchema),
  partiesController.createCustomer
);
router.get(
  '/customers/:id',
  validateParams(uuidParamSchema),
  partiesController.getCustomerLedger
);
router.patch(
  '/customers/:id',
  requirePermission('parties.manage'),
  validateParams(uuidParamSchema),
  validateBody(updateCustomerSchema),
  partiesController.updateCustomer
);
router.post(
  '/customers/:id/khata',
  requirePermission('parties.manage'),
  validateParams(uuidParamSchema),
  validateBody(customerKhataEntrySchema),
  requireIdempotency,
  partiesController.addCustomerKhata
);

router.get(
  '/suppliers',
  validateQuery(supplierListQuerySchema),
  partiesController.listSuppliers
);
router.post(
  '/suppliers',
  requirePermission('parties.manage'),
  validateBody(createSupplierSchema),
  partiesController.createSupplier
);
router.get(
  '/suppliers/:id',
  validateParams(uuidParamSchema),
  partiesController.getSupplierLedger
);
router.patch(
  '/suppliers/:id',
  requirePermission('parties.manage'),
  validateParams(uuidParamSchema),
  validateBody(updateSupplierSchema),
  partiesController.updateSupplier
);
router.post(
  '/suppliers/:id/payments',
  requirePermission('parties.manage'),
  validateParams(uuidParamSchema),
  validateBody(supplierPaymentSchema),
  requireIdempotency,
  partiesController.paySupplier
);

export const partiesRouter = router;
