import type { UserRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { AppError } from '../errors/AppError';

interface AccessJwtPayload {
  readonly sub: string;
  readonly sid: string;
  readonly role: UserRole;
  readonly tv: number;
  readonly type: 'access';
}

function isValidAccessPayload(raw: unknown): raw is AccessJwtPayload {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.sub === 'string' &&
    typeof obj.sid === 'string' &&
    typeof obj.role === 'string' &&
    typeof obj.tv === 'number' &&
    obj.type === 'access'
  );
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    return next(AppError.unauthorized());
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return next(AppError.unauthorized());
  }

  let decoded: unknown;
  try {
    decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: 'hisabpottro-api',
      audience: 'hisabpottro-client',
    });
  } catch {
    return next(AppError.unauthorized('সেশন মেয়াদোত্তীর্ণ বা অকার্যকর টোকেন'));
  }

  if (!isValidAccessPayload(decoded)) {
    return next(AppError.unauthorized());
  }

  const user = await prisma.user.findFirst({
    where: {
      id: decoded.sub,
      shopId: decoded.sid,
      deletedAt: null,
      isActive: true,
      shop: { deletedAt: null },
    },
    select: {
      id: true,
      shopId: true,
      role: true,
      tokenVersion: true,
    },
  });

  if (!user || user.tokenVersion !== decoded.tv) {
    return next(AppError.unauthorized('অ্যাকাউন্ট নিষ্ক্রিয় বা সেশন বাতিল হয়েছে'));
  }

  req.auth = {
    userId: user.id,
    shopId: user.shopId,
    role: user.role,
    tokenVersion: user.tokenVersion,
  };
  next();
}
