import { Prisma } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

import { env } from '../../config/env';
import { AppError } from '../errors/AppError';

export function notFoundHandler(
  _req: Request,
  _res: Response,
  next: NextFunction
): void {
  next(AppError.notFound('সার্ভার রুট পাওয়া যায়নি'));
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId = res.locals.requestId ?? null;

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
      requestId,
    });
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({
      success: false,
      error: {
        code: 'BAD_REQUEST',
        message: 'অকার্যকর JSON রিকোয়েস্ট বডি',
      },
      requestId,
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(422).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'প্রদত্ত তথ্য সঠিক নয়',
        details: err.flatten().fieldErrors,
      },
      requestId,
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({
        success: false,
        error: {
          code: 'CONFLICT',
          message: 'এই তথ্যটি ইতোমধ্যেই বিদ্যমান রয়েছে',
        },
        requestId,
      });
      return;
    }
    if (err.code === 'P2003') {
      res.status(400).json({
        success: false,
        error: {
          code: 'BAD_REQUEST',
          message: 'সংশ্লিষ্ট রেফারেন্স তথ্য পাওয়া যায়নি',
        },
        requestId,
      });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'কাঙ্ক্ষিত তথ্য পাওয়া যায়নি',
        },
        requestId,
      });
      return;
    }
  }

  if (env.NODE_ENV !== 'test') {
    console.error(`[${requestId ?? 'no-id'}] Unhandled error:`, err);
  }

  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'সার্ভারে অপ্রত্যাশিত সমস্যা হয়েছে — কিছুক্ষণ পর চেষ্টা করুন',
    },
    requestId,
  });
}
