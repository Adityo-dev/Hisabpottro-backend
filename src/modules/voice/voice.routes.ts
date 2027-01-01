import express, { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { requireIdempotency } from '../../common/middleware/idempotency';
import { voiceRateLimiter } from '../../common/middleware/rateLimiter';
import { validateBody } from '../../common/middleware/validate';
import { voiceController } from './voice.controller';
import {
  executeVoiceSchema,
  interpretVoiceSchema,
  speakVoiceSchema,
} from './voice.schema';

const router = Router();

router.use(
  voiceRateLimiter,
  express.json({ limit: '4mb' }),
  authenticate
);

router.get('/capabilities', voiceController.capabilities);
router.post(
  '/interpret',
  validateBody(interpretVoiceSchema),
  voiceController.interpret
);
router.post(
  '/speak',
  validateBody(speakVoiceSchema),
  voiceController.speak
);
router.post(
  '/execute',
  validateBody(executeVoiceSchema),
  requireIdempotency,
  voiceController.execute
);

export const voiceRouter = router;
