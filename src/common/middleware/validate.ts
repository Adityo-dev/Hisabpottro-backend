import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';

import { AppError } from '../errors/AppError';

export function validateBody<T extends z.ZodTypeAny>(
  schema: T
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        AppError.validation(
          'প্রদত্ত তথ্য সঠিক নয়',
          parsed.error.flatten().fieldErrors
        )
      );
    }
    res.locals.validatedBody = parsed.data;
    next();
  };
}

export function validateQuery<T extends z.ZodTypeAny>(
  schema: T
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return next(
        AppError.validation(
          'অনুসন্ধান প্যারামিটার সঠিক নয়',
          parsed.error.flatten().fieldErrors
        )
      );
    }
    res.locals.validatedQuery = parsed.data;
    next();
  };
}

export function validateParams<T extends z.ZodTypeAny>(
  schema: T
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      return next(
        AppError.validation(
          'রিকোয়েস্ট আইডি সঠিক নয়',
          parsed.error.flatten().fieldErrors
        )
      );
    }
    res.locals.validatedParams = parsed.data;
    next();
  };
}

export function getBody<T>(res: Response): T {
  return res.locals.validatedBody as T;
}

export function getQuery<T>(res: Response): T {
  return res.locals.validatedQuery as T;
}

export function getParams<T>(res: Response): T {
  return res.locals.validatedParams as T;
}
