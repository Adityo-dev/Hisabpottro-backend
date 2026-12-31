import { z, type ZodType } from 'zod';

import { paginationQuerySchema } from '../common/utils/pagination';
import {
  changeCredentialsSchema,
  loginPasswordSchema,
  loginPinSchema,
  logoutSchema,
  refreshTokenSchema,
  registerShopSchema,
} from '../modules/auth/auth.schema';
import {
  cashbookQuerySchema,
  createCashbookEntrySchema,
} from '../modules/cashbook/cashbook.schema';
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  expenseCategoriesQuerySchema,
  expensesOverviewQuerySchema,
  expensesQuerySchema,
  updateExpenseSchema,
} from '../modules/expenses/expenses.schema';
import { paymentsQuerySchema } from '../modules/payments/payments.schema';
import {
  stockAdjustmentSchema,
  stockMovementQuerySchema,
  stockTransferSchema,
} from '../modules/inventory/inventory.schema';
import {
  deleteAssetSchema,
  uploadSignatureSchema,
} from '../modules/media/media.schema';
import {
  createCustomerSchema,
  createSupplierSchema,
  customerKhataEntrySchema,
  customerListQuerySchema,
  supplierListQuerySchema,
  supplierPaymentSchema,
  updateCustomerSchema,
  updateSupplierSchema,
} from '../modules/parties/parties.schema';
import {
  bulkArchiveSchema,
  bulkPriceUpdateSchema,
  createBrandSchema,
  createCategorySchema,
  createProductSchema,
  createVariantSchema,
  csvImportSchema,
  productQuerySchema,
  updateBrandSchema,
  updateCategorySchema,
  updateProductSchema,
} from '../modules/products/products.schema';
import {
  createPurchaseSchema,
  payPurchaseDueSchema,
  purchaseReturnSchema,
  purchasesQuerySchema,
} from '../modules/purchases/purchases.schema';
import {
  dashboardQuerySchema,
  profitLossQuerySchema,
  reportsOverviewQuerySchema,
} from '../modules/reports/reports.schema';
import {
  collectSalePaymentSchema,
  createSaleSchema,
  saleReturnSchema,
  salesQuerySchema,
} from '../modules/sales/sales.schema';
import {
  updateShopSchema,
  updateShopSettingsSchema,
} from '../modules/shops/shops.schema';
import {
  createUserSchema,
  updateUserSchema,
} from '../modules/users/users.schema';
import {
  executeVoiceSchema,
  interpretVoiceSchema,
  speakVoiceSchema,
} from '../modules/voice/voice.schema';

type JsonRecord = Record<string, unknown>;

function zodToSchema(schema: ZodType): JsonRecord {
  const jsonSchema = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    unrepresentable: 'any',
    io: 'input',
  }) as JsonRecord;
  const { $schema: _ignored, ...rest } = jsonSchema;
  return rest;
}

function queryParamsFromZod(schema: ZodType): readonly JsonRecord[] {
  const jsonSchema = zodToSchema(schema);
  const properties = (jsonSchema.properties ?? {}) as Record<string, JsonRecord>;
  const requiredSet = new Set(
    Array.isArray(jsonSchema.required)
      ? (jsonSchema.required as readonly string[])
      : []
  );

  return Object.entries(properties).map(([name, propSchema]) => ({
    name,
    in: 'query',
    required: requiredSet.has(name),
    schema: propSchema,
  }));
}

function jsonBody(schema: ZodType, example?: JsonRecord): JsonRecord {
  return {
    required: true,
    content: {
      'application/json': {
        schema: zodToSchema(schema),
        ...(example ? { example } : {}),
      },
    },
  };
}

const uuidIdParam: JsonRecord = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
};

const authSecurity = [{ bearerAuth: [] }];

const standardResponses: JsonRecord = {
  '200': {
    description: 'Successful JSON envelope',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiSuccessEnvelope' },
      },
    },
  },
  '400': { description: 'Bad Request / Malformed JSON' },
  '401': { description: 'Unauthorized (missing/invalid/expired JWT)' },
  '403': { description: 'Forbidden (insufficient RBAC permission)' },
  '422': { description: 'Validation Error' },
};

function okResponses(created = false): JsonRecord {
  if (!created) {
    return standardResponses;
  }
  const { '200': _ok, ...errors } = standardResponses;
  return {
    '201': {
      description: 'Created JSON envelope',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ApiSuccessEnvelope' },
        },
      },
    },
    ...errors,
  };
}

export function buildOpenApiSpec(port: number): JsonRecord {
  return {
    openapi: '3.0.3',
    info: {
      title: 'HisabPottro (হিসাবপত্তর) REST API',
      version: '1.0.0',
      description: [
        'হিসাবপত্তর রিটেইল ম্যানেজমেন্ট ব্যাকএন্ড API ডকুমেন্টেশন ও ইন্টারঅ্যাক্টিভ টেস্ট কনসোল।',
        '',
        '**কীভাবে টেস্ট করবেন:**',
        '1. নিচে **Auth → POST /api/v1/auth/login** খুলে **Try it out** → **Execute** চাপুন (ডেমো ফোন `01711112233`, পাসওয়ার্ড `Hisab@1234`)।',
        '2. রেসপন্স থেকে `data.tokens.accessToken` কপি করুন।',
        '3. উপরের **Authorize** বাটনে ক্লিক করে ওই টোকেনটি পেস্ট করুন — এরপর সব protected রুট এক ক্লিকেই রান করতে পারবেন।',
      ].join('\n'),
    },
    servers: [
      {
        url: `http://localhost:${port}`,
        description: 'Local Development Server',
      },
    ],
    tags: [
      { name: 'Health', description: 'সার্ভার ও ডাটাবেজ হেলথ চেক' },
      { name: 'Auth', description: 'দোকান নিবন্ধন, লগইন, টোকেন রিফ্রেশ ও লগআউট' },
      { name: 'Shop', description: 'দোকানের প্রোফাইল, সেটিংস ও অডিট লগ' },
      { name: 'Users', description: 'পরিবার ও স্টাফ অ্যাকাউন্ট (RBAC)' },
      { name: 'Media', description: 'Cloudinary স্বাক্ষরিত আপলোড ও অ্যাসেট' },
      { name: 'Products', description: 'ক্যাটাগরি, ব্র্যান্ড, পণ্য, ভ্যারিয়েন্ট ও বাল্ক আপডেট' },
      { name: 'Inventory', description: 'স্টক লেজার, মুভমেন্ট ও সমন্বয়' },
      { name: 'Customers', description: 'কাস্টমার, বাকি খাতা ও বাকি আদায়' },
      { name: 'Suppliers', description: 'সাপ্লায়ার, দেনা খাতা ও পরিশোধ' },
      { name: 'Sales', description: 'POS বিক্রয় চালান ও রিটার্ন' },
      { name: 'Purchases', description: 'সাপ্লায়ার ক্রয় চালান ও WAC আপডেট' },
      { name: 'Expenses', description: 'খরচের ক্যাটাগরি ও দৈনিক খরচ' },
      { name: 'Cashbook', description: 'ক্যাশবুক স্থিতি ও এন্ট্রি' },
      { name: 'Reports', description: 'ড্যাশবোর্ড KPI ও লাভ-ক্ষতি রিপোর্ট' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'POST /api/v1/auth/login থেকে পাওয়া accessToken দিন',
        },
      },
      schemas: {
        ApiSuccessEnvelope: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            data: { type: 'object', additionalProperties: true },
            meta: { type: 'object', additionalProperties: true },
            requestId: { type: 'string', nullable: true },
          },
        },
      },
    },
    paths: {
      '/api/v1/health': {
        get: {
          tags: ['Health'],
          summary: 'ডাটাবেজ কানেকশন ও API হেলথ চেক',
          responses: {
            '200': { description: 'Service & DB connected' },
            '503': { description: 'Database unavailable' },
          },
        },
      },
      '/api/v1/auth/register-shop': {
        post: {
          tags: ['Auth'],
          summary: 'নতুন দোকান ও মালিক অ্যাকাউন্ট তৈরি',
          requestBody: jsonBody(registerShopSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'মোবাইল নম্বর ও পাসওয়ার্ড দিয়ে লগইন',
          requestBody: jsonBody(loginPasswordSchema, {
            phone: '01711112233',
            password: 'Hisab@1234',
          }),
          responses: okResponses(),
        },
      },
      '/api/v1/auth/login-pin': {
        post: {
          tags: ['Auth'],
          summary: 'মোবাইল নম্বর ও ৪ সংখ্যার পিন দিয়ে দ্রুত লগইন',
          requestBody: jsonBody(loginPinSchema, {
            phone: '01711112233',
            pin: '1234',
          }),
          responses: okResponses(),
        },
      },
      '/api/v1/auth/refresh': {
        post: {
          tags: ['Auth'],
          summary: 'রিফ্রেশ টোকেন দিয়ে নতুন অ্যাক্সেস টোকেন নেওয়া',
          requestBody: jsonBody(refreshTokenSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/auth/logout': {
        post: {
          tags: ['Auth'],
          summary: 'সেশন লগআউট',
          security: authSecurity,
          requestBody: jsonBody(logoutSchema, { allDevices: false }),
          responses: okResponses(),
        },
      },
      '/api/v1/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'বর্তমান লগইন করা ইউজার ও দোকানের তথ্য',
          security: authSecurity,
          responses: okResponses(),
        },
      },
      '/api/v1/auth/change-credentials': {
        post: {
          tags: ['Auth'],
          summary: 'পাসওয়ার্ড বা পিন পরিবর্তন',
          security: authSecurity,
          requestBody: jsonBody(changeCredentialsSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/shop': {
        get: {
          tags: ['Shop'],
          summary: 'দোকানের প্রোফাইল ও সেটিংস দেখা',
          security: authSecurity,
          responses: okResponses(),
        },
        patch: {
          tags: ['Shop'],
          summary: 'দোকানের তথ্য আপডেট',
          security: authSecurity,
          requestBody: jsonBody(updateShopSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/shop/settings': {
        patch: {
          tags: ['Shop'],
          summary: 'দোকানের সেটিংস আপডেট',
          security: authSecurity,
          requestBody: jsonBody(updateShopSettingsSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/shop/audit-logs': {
        get: {
          tags: ['Shop'],
          summary: 'দোকানের অডিট লগ তালিকা (owner/admin)',
          security: authSecurity,
          parameters: queryParamsFromZod(paginationQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/users': {
        get: {
          tags: ['Users'],
          summary: 'স্টাফ ও ইউজার তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(paginationQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Users'],
          summary: 'নতুন স্টাফ/ইউজার যোগ',
          security: authSecurity,
          requestBody: jsonBody(createUserSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/users/{id}': {
        get: {
          tags: ['Users'],
          summary: 'একজন স্টাফ/সদস্যের বিবরণ ও কাজের ইতিহাস',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
        patch: {
          tags: ['Users'],
          summary: 'ইউজারের রোল বা তথ্য আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateUserSchema),
          responses: okResponses(),
        },
        delete: {
          tags: ['Users'],
          summary: 'ইউজার নিষ্ক্রিয়/মুছে ফেলা',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/media/upload-signature': {
        post: {
          tags: ['Media'],
          summary: 'Cloudinary-তে ছবি আপলোডের signed প্যারামিটার তৈরি',
          security: authSecurity,
          requestBody: jsonBody(uploadSignatureSchema, { entity: 'products' }),
          responses: okResponses(),
        },
      },
      '/api/v1/media/asset': {
        delete: {
          tags: ['Media'],
          summary: 'Cloudinary থেকে দোকানের ছবি মুছে ফেলা',
          security: authSecurity,
          requestBody: jsonBody(deleteAssetSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/products/categories': {
        get: {
          tags: ['Products'],
          summary: 'পণ্যের ক্যাটাগরি তালিকা',
          security: authSecurity,
          responses: okResponses(),
        },
        post: {
          tags: ['Products'],
          summary: 'নতুন ক্যাটাগরি তৈরি',
          security: authSecurity,
          requestBody: jsonBody(createCategorySchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/products/categories/{id}': {
        patch: {
          tags: ['Products'],
          summary: 'ক্যাটাগরি আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateCategorySchema),
          responses: okResponses(),
        },
        delete: {
          tags: ['Products'],
          summary: 'ক্যাটাগরি ডিলিট',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/products/brands': {
        get: {
          tags: ['Products'],
          summary: 'ব্র্যান্ড তালিকা',
          security: authSecurity,
          responses: okResponses(),
        },
        post: {
          tags: ['Products'],
          summary: 'নতুন ব্র্যান্ড তৈরি',
          security: authSecurity,
          requestBody: jsonBody(createBrandSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/products/brands/{id}': {
        patch: {
          tags: ['Products'],
          summary: 'ব্র্যান্ড আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateBrandSchema),
          responses: okResponses(),
        },
        delete: {
          tags: ['Products'],
          summary: 'ব্র্যান্ড ডিলিট',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/products': {
        get: {
          tags: ['Products'],
          summary: 'পণ্যের তালিকা (সার্চ, ফিল্টার ও পেজিনেশনসহ)',
          security: authSecurity,
          parameters: queryParamsFromZod(productQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Products'],
          summary: 'নতুন পণ্য যোগ',
          security: authSecurity,
          requestBody: jsonBody(createProductSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/products/bulk-price': {
        post: {
          tags: ['Products'],
          summary: 'একাধিক পণ্যের দাম একসাথে আপডেট',
          security: authSecurity,
          requestBody: jsonBody(bulkPriceUpdateSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/products/bulk-archive': {
        post: {
          tags: ['Products'],
          summary: 'একাধিক পণ্য একসাথে আর্কাইভ বা সক্রিয় করা',
          security: authSecurity,
          requestBody: jsonBody(bulkArchiveSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/products/variants/{id}': {
        delete: {
          tags: ['Products'],
          summary: 'পণ্যের ভ্যারিয়েন্ট ডিলিট',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/products/import-csv': {
        post: {
          tags: ['Products'],
          summary: 'CSV সারি থেকে বাল্ক পণ্য ইমপোর্ট',
          security: authSecurity,
          requestBody: jsonBody(csvImportSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/products/{id}': {
        get: {
          tags: ['Products'],
          summary: 'একটি পণ্যের বিস্তারিত তথ্য ও বর্তমান স্টক',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
        patch: {
          tags: ['Products'],
          summary: 'পণ্যের তথ্য আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateProductSchema),
          responses: okResponses(),
        },
        delete: {
          tags: ['Products'],
          summary: 'পণ্য ডিলিট (সফট ডিলিট)',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/products/{id}/variants': {
        post: {
          tags: ['Products'],
          summary: 'পণ্যে নতুন ভ্যারিয়েন্ট যোগ',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(createVariantSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/inventory': {
        get: {
          tags: ['Inventory'],
          summary: 'বর্তমান স্টক ও ইনভেন্টরি ভ্যালুয়েশন',
          security: authSecurity,
          responses: okResponses(),
        },
      },
      '/api/v1/inventory/movements': {
        get: {
          tags: ['Inventory'],
          summary: 'স্টক মুভমেন্ট লেজার ইতিহাস',
          security: authSecurity,
          parameters: queryParamsFromZod(stockMovementQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/inventory/adjustments': {
        post: {
          tags: ['Inventory'],
          summary: 'ম্যানুয়াল স্টক সমন্বয় (যোগ/বিয়োগ)',
          security: authSecurity,
          requestBody: jsonBody(stockAdjustmentSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/inventory/transfers': {
        post: {
          tags: ['Inventory'],
          summary: 'অভ্যন্তরীণ গুদাম/কাউন্টার স্টক ট্রান্সফার',
          security: authSecurity,
          requestBody: jsonBody(stockTransferSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/customers': {
        get: {
          tags: ['Customers'],
          summary: 'কাস্টমার ও তাদের বাকি স্থিতি তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(customerListQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Customers'],
          summary: 'নতুন কাস্টমার যোগ',
          security: authSecurity,
          requestBody: jsonBody(createCustomerSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/customers/{id}': {
        get: {
          tags: ['Customers'],
          summary: 'নির্দিষ্ট কাস্টমারের খাতা/লেজার',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
        patch: {
          tags: ['Customers'],
          summary: 'কাস্টমারের তথ্য আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateCustomerSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/customers/{id}/khata': {
        post: {
          tags: ['Customers'],
          summary: 'কাস্টমারের বাকি যোগ অথবা বাকি আদায় এন্ট্রি',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(customerKhataEntrySchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/suppliers': {
        get: {
          tags: ['Suppliers'],
          summary: 'সাপ্লায়ার ও তাদের দেনা স্থিতি তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(supplierListQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Suppliers'],
          summary: 'নতুন সাপ্লায়ার যোগ',
          security: authSecurity,
          requestBody: jsonBody(createSupplierSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/suppliers/{id}': {
        get: {
          tags: ['Suppliers'],
          summary: 'নির্দিষ্ট সাপ্লায়ারের খাতা/লেজার',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
        patch: {
          tags: ['Suppliers'],
          summary: 'সাপ্লায়ারের তথ্য আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateSupplierSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/suppliers/{id}/payments': {
        post: {
          tags: ['Suppliers'],
          summary: 'সাপ্লায়ারের পাওনা পরিশোধ',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(supplierPaymentSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/sales': {
        get: {
          tags: ['Sales'],
          summary: 'বিক্রয় চালানের তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(salesQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Sales'],
          summary: 'নতুন POS বিক্রয় চালান তৈরি',
          security: authSecurity,
          requestBody: jsonBody(createSaleSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/sales/{id}': {
        get: {
          tags: ['Sales'],
          summary: 'একটি বিক্রয় চালানের আইটেম ও পেমেন্ট বিস্তারিত',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/sales/{id}/payments': {
        post: {
          tags: ['Sales'],
          summary: 'বিক্রয় চালানের বকেয়া টাকা আদায়',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(collectSalePaymentSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/sales/{id}/return': {
        post: {
          tags: ['Sales'],
          summary: 'বিক্রিত পণ্য আংশিক বা সম্পূর্ণ রিটার্ন',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(saleReturnSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/purchases': {
        get: {
          tags: ['Purchases'],
          summary: 'ক্রয় চালানের তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(purchasesQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Purchases'],
          summary: 'নতুন সাপ্লায়ার ক্রয় চালান তৈরি',
          security: authSecurity,
          requestBody: jsonBody(createPurchaseSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/purchases/{id}': {
        get: {
          tags: ['Purchases'],
          summary: 'একটি ক্রয় চালানের বিস্তারিত',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/purchases/{id}/payments': {
        post: {
          tags: ['Purchases'],
          summary: 'ক্রয় চালানের বকেয়া দেনা পরিশোধ',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(payPurchaseDueSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/purchases/{id}/return': {
        post: {
          tags: ['Purchases'],
          summary: 'ক্রয়কৃত পণ্য আংশিক বা সম্পূর্ণ রিটার্ন',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(purchaseReturnSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/expenses/categories': {
        get: {
          tags: ['Expenses'],
          summary: 'খরচের ক্যাটাগরি তালিকা (পিরিয়ড মোট খরচসহ)',
          security: authSecurity,
          parameters: queryParamsFromZod(expenseCategoriesQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Expenses'],
          summary: 'নতুন খরচের ক্যাটাগরি তৈরি',
          security: authSecurity,
          requestBody: jsonBody(createExpenseCategorySchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/expenses/categories/{id}': {
        delete: {
          tags: ['Expenses'],
          summary: 'অব্যবহৃত খরচের ক্যাটাগরি মুছে ফেলা',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/expenses/overview': {
        get: {
          tags: ['Expenses'],
          summary: 'খরচের সম্পূর্ণ ওভারভিউ ও খাতভিত্তিক সারাংশ',
          security: authSecurity,
          parameters: queryParamsFromZod(expensesOverviewQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/expenses': {
        get: {
          tags: ['Expenses'],
          summary: 'দোকানের খরচের তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(expensesQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Expenses'],
          summary: 'নতুন খরচ এন্ট্রি (ক্যাশবুকে স্বয়ংক্রিয়ভাবে যুক্ত হয়)',
          security: authSecurity,
          requestBody: jsonBody(createExpenseSchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/expenses/{id}': {
        patch: {
          tags: ['Expenses'],
          summary: 'খরচের তথ্য আপডেট',
          security: authSecurity,
          parameters: [uuidIdParam],
          requestBody: jsonBody(updateExpenseSchema),
          responses: okResponses(),
        },
        delete: {
          tags: ['Expenses'],
          summary: 'খরচ মুছে ফেলা',
          security: authSecurity,
          parameters: [uuidIdParam],
          responses: okResponses(),
        },
      },
      '/api/v1/cashbook': {
        get: {
          tags: ['Cashbook'],
          summary: 'পেমেন্ট মেথড অনুযায়ী ক্যাশ স্থিতি ও এন্ট্রি তালিকা',
          security: authSecurity,
          parameters: queryParamsFromZod(cashbookQuerySchema),
          responses: okResponses(),
        },
        post: {
          tags: ['Cashbook'],
          summary: 'ম্যানুয়াল ক্যাশবুক এন্ট্রি যোগ',
          security: authSecurity,
          requestBody: jsonBody(createCashbookEntrySchema),
          responses: okResponses(true),
        },
      },
      '/api/v1/payments': {
        get: {
          tags: ['Payments'],
          summary: 'সকল পেমেন্ট অ্যাকাউন্ট সারাংশ ও লেনদেন ইতিহাস',
          security: authSecurity,
          parameters: queryParamsFromZod(paymentsQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/reports/dashboard': {
        get: {
          tags: ['Reports'],
          summary: 'ড্যাশবোর্ড KPI, ৭ দিনের চার্ট, লো-স্টক ও সাম্প্রতিক লেনদেন',
          security: authSecurity,
          parameters: queryParamsFromZod(dashboardQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/reports/overview': {
        get: {
          tags: ['Reports'],
          summary: 'সম্পূর্ণ রিপোর্টস ওভারভিউ (P&L, সেরা পণ্য, স্টক ও বাকি)',
          security: authSecurity,
          parameters: queryParamsFromZod(reportsOverviewQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/reports/profit-loss': {
        get: {
          tags: ['Reports'],
          summary: 'লাভ-ক্ষতি (P&L), শীর্ষ বিক্রিত পণ্য ও পেমেন্ট ব্রেকডাউন',
          security: authSecurity,
          parameters: queryParamsFromZod(profitLossQuerySchema),
          responses: okResponses(),
        },
      },
      '/api/v1/voice/capabilities': {
        get: {
          tags: ['Voice'],
          summary: 'দোকানের ভয়েস অ্যাসিস্ট্যান্ট সক্ষমতা ও AI মোড স্ট্যাটাস',
          security: authSecurity,
          responses: okResponses(),
        },
      },
      '/api/v1/voice/interpret': {
        post: {
          tags: ['Voice'],
          summary: 'অডিও বা বাংলা/Banglish কমান্ড বিশ্লেষণ ও প্রিভিউ তৈরি',
          security: authSecurity,
          requestBody: jsonBody(interpretVoiceSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/voice/speak': {
        post: {
          tags: ['Voice'],
          summary: 'বাংলা বা ইংরেজি উত্তর প্রাকৃতিক মানবকণ্ঠে অডিও রূপান্তর (TTS)',
          security: authSecurity,
          requestBody: jsonBody(speakVoiceSchema),
          responses: okResponses(),
        },
      },
      '/api/v1/voice/execute': {
        post: {
          tags: ['Voice'],
          summary: 'নিশ্চিতকৃত ভয়েস অ্যাকশন ডাটাবেজে সংরক্ষণ',
          security: authSecurity,
          requestBody: jsonBody(executeVoiceSchema),
          responses: okResponses(true),
        },
      },
    },
  };
}
