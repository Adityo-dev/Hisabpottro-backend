import type { Request, Response } from 'express';

import { getBody } from '../../common/middleware/validate';
import { sendSuccess } from '../../common/utils/apiResponse';
import type {
  ChangeCredentialsInput,
  LoginPasswordInput,
  LoginPinInput,
  LogoutInput,
  RefreshTokenInput,
  RegisterShopInput,
} from './auth.schema';
import { authService } from './auth.service';

export const authController = {
  async registerShop(req: Request, res: Response) {
    const input = getBody<RegisterShopInput>(res);
    const data = await authService.registerShop(input, req.ip);
    sendSuccess(res, data, 201);
  },

  async loginPassword(req: Request, res: Response) {
    const input = getBody<LoginPasswordInput>(res);
    const data = await authService.loginWithCredentials('password', input, req.ip);
    sendSuccess(res, data);
  },

  async loginPin(req: Request, res: Response) {
    const input = getBody<LoginPinInput>(res);
    const data = await authService.loginWithCredentials('pin', input, req.ip);
    sendSuccess(res, data);
  },

  async refresh(_req: Request, res: Response) {
    const input = getBody<RefreshTokenInput>(res);
    const data = await authService.refreshSession(input);
    sendSuccess(res, data);
  },

  async logout(req: Request, res: Response) {
    const input = getBody<LogoutInput>(res);
    await authService.logout(req.auth!.userId, input);
    sendSuccess(res, { loggedOut: true });
  },

  async me(req: Request, res: Response) {
    const data = await authService.getSessionProfile(
      req.auth!.userId,
      req.auth!.shopId
    );
    sendSuccess(res, data);
  },

  async changeCredentials(req: Request, res: Response) {
    const input = getBody<ChangeCredentialsInput>(res);
    await authService.changeCredentials(
      req.auth!.userId,
      req.auth!.shopId,
      input,
      req.ip
    );
    sendSuccess(res, { updated: true });
  },
};
