import { rateLimit } from 'express-rate-limit';

import { env } from '../../config/env';

const isTest = env.NODE_ENV === 'test';

export const generalRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'অতিরিক্ত রিকোয়েস্ট পাঠানো হয়েছে — কিছুক্ষণ পর চেষ্টা করুন',
    },
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'অতিরিক্ত লগইন চেষ্টা — ১৫ মিনিট পর আবার চেষ্টা করুন',
    },
  },
});

export const voiceRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 25,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'অতিরিক্ত ভয়েস রিকোয়েস্ট — কিছুক্ষণ পর চেষ্টা করুন',
    },
  },
});
