import { Router } from 'express';

import { sendSuccess } from '../../common/utils/apiResponse';
import { prisma } from '../../config/prisma';

const router = Router();

router.get('/', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    sendSuccess(res, {
      status: 'ok',
      service: 'hisabpottro-backend',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'ডাটাবেজ সংযোগ পাওয়া যায়নি',
      },
      requestId: res.locals.requestId ?? null,
    });
  }
});

export const healthRouter = router;
