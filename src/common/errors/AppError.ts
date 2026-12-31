export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'ACCOUNT_LOCKED'
  | 'INSUFFICIENT_STOCK'
  | 'TOO_MANY_REQUESTS'
  | 'CLOUDINARY_NOT_CONFIGURED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly isOperational = true;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, 'BAD_REQUEST', message, details);
  }

  static validation(message: string, details?: unknown): AppError {
    return new AppError(422, 'VALIDATION_ERROR', message, details);
  }

  static unauthorized(
    message = 'অননুমোদিত প্রবেশাধিকার — অনুগ্রহ করে আবার লগইন করুন'
  ): AppError {
    return new AppError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(
    message = 'এই কাজের জন্য আপনার প্রয়োজনীয় অনুমতি নেই'
  ): AppError {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'কাঙ্ক্ষিত তথ্য পাওয়া যায়নি'): AppError {
    return new AppError(404, 'NOT_FOUND', message);
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError(409, 'CONFLICT', message, details);
  }

  static locked(message: string): AppError {
    return new AppError(423, 'ACCOUNT_LOCKED', message);
  }

  static serviceUnavailable(code: ErrorCode, message: string): AppError {
    return new AppError(503, code, message);
  }
}
