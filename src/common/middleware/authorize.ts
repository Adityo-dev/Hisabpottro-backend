import type { UserRole } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import {
  hasPermission,
  type PermissionKey,
} from '../constants/permissions';
import { AppError } from '../errors/AppError';

export function requirePermission(permission: PermissionKey): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) {
      return next(AppError.unauthorized());
    }
    if (!hasPermission(auth.role, permission)) {
      return next(AppError.forbidden());
    }
    next();
  };
}

export function requireRoles(...roles: readonly UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) {
      return next(AppError.unauthorized());
    }
    if (!roles.includes(auth.role)) {
      return next(AppError.forbidden());
    }
    next();
  };
}
