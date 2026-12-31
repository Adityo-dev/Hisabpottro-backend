import type { UserRole } from '@prisma/client';

export interface AuthContext {
  readonly userId: string;
  readonly shopId: string;
  readonly role: UserRole;
  readonly tokenVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }

    interface Locals {
      requestId?: string;
      validatedBody?: unknown;
      validatedQuery?: unknown;
      validatedParams?: unknown;
    }
  }
}

export {};
