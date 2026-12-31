import { Router } from 'express';

import { authenticate } from '../../common/middleware/authenticate';
import { authRateLimiter } from '../../common/middleware/rateLimiter';
import { validateBody } from '../../common/middleware/validate';
import { authController } from './auth.controller';
import {
  changeCredentialsSchema,
  loginPasswordSchema,
  loginPinSchema,
  logoutSchema,
  refreshTokenSchema,
  registerShopSchema,
} from './auth.schema';

const router = Router();

router.post(
  '/register-shop',
  authRateLimiter,
  validateBody(registerShopSchema),
  authController.registerShop
);
router.post(
  '/login',
  authRateLimiter,
  validateBody(loginPasswordSchema),
  authController.loginPassword
);
router.post(
  '/login-pin',
  authRateLimiter,
  validateBody(loginPinSchema),
  authController.loginPin
);
router.post(
  '/refresh',
  authRateLimiter,
  validateBody(refreshTokenSchema),
  authController.refresh
);
router.post(
  '/logout',
  authenticate,
  validateBody(logoutSchema),
  authController.logout
);
router.get('/me', authenticate, authController.me);
router.post(
  '/change-credentials',
  authenticate,
  authRateLimiter,
  validateBody(changeCredentialsSchema),
  authController.changeCredentials
);

export const authRouter = router;
