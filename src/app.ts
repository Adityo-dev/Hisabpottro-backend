import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import { AppError } from './common/errors/AppError';
import {
  errorHandler,
  notFoundHandler,
} from './common/middleware/errorHandler';
import { generalRateLimiter } from './common/middleware/rateLimiter';
import { requestIdMiddleware } from './common/middleware/requestId';
import { env } from './config/env';
import { swaggerRouter } from './docs/swagger.routes';
import { authRouter } from './modules/auth/auth.routes';
import { cashbookRouter } from './modules/cashbook/cashbook.routes';
import { expensesRouter } from './modules/expenses/expenses.routes';
import { healthRouter } from './modules/health/health.routes';
import { inventoryRouter } from './modules/inventory/inventory.routes';
import { mediaRouter } from './modules/media/media.routes';
import { partiesRouter } from './modules/parties/parties.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { productsRouter } from './modules/products/products.routes';
import { purchasesRouter } from './modules/purchases/purchases.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { salesRouter } from './modules/sales/sales.routes';
import { shopsRouter } from './modules/shops/shops.routes';
import { usersRouter } from './modules/users/users.routes';
import { voiceRouter } from './modules/voice/voice.routes';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const devSameOriginAllowed =
    env.NODE_ENV === 'development'
      ? new Set([
          `http://localhost:${env.PORT}`,
          `http://127.0.0.1:${env.PORT}`,
        ])
      : null;

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (
          env.corsOriginList.includes(origin) ||
          devSameOriginAllowed?.has(origin)
        ) {
          callback(null, true);
          return;
        }
        callback(
          AppError.forbidden('অননুমোদিত অরিজিন থেকে রিকোয়েস্ট গ্রহণযোগ্য নয়')
        );
      },
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Request-Id',
        'Idempotency-Key',
      ],
      exposedHeaders: ['X-Request-Id', 'X-Idempotent-Replayed'],
      credentials: false,
      maxAge: 86400,
    })
  );

  app.use(requestIdMiddleware);

  if (env.NODE_ENV === 'development') {
    app.use('/api-docs', swaggerRouter);
    app.get('/docs', (_req, res) => {
      res.redirect('/api-docs');
    });
  }

  app.use(generalRateLimiter);
  app.use('/api/v1/voice', voiceRouter);
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  app.use('/api/v1/health', healthRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/shop', shopsRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/media', mediaRouter);
  app.use('/api/v1/products', productsRouter);
  app.use('/api/v1/inventory', inventoryRouter);
  app.use('/api/v1/sales', salesRouter);
  app.use('/api/v1/purchases', purchasesRouter);
  app.use('/api/v1/expenses', expensesRouter);
  app.use('/api/v1/cashbook', cashbookRouter);
  app.use('/api/v1/payments', paymentsRouter);
  app.use('/api/v1/reports', reportsRouter);
  app.use('/api/v1', partiesRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
