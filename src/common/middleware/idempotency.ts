import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../errors/AppError';

interface IdempotencyRecord {
  readonly statusCode: number;
  readonly body: unknown;
  readonly requestHash: string;
  readonly expiresAt: number;
}

interface InFlightResult {
  readonly succeeded: boolean;
  readonly statusCode: number;
  readonly body: unknown;
  readonly requestHash: string;
}

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;

const completedStore = new Map<string, IdempotencyRecord>();
const inFlightStore = new Map<string, Promise<InFlightResult>>();

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

function hashBody(body: unknown): string {
  return crypto
    .createHash('sha256')
    .update(stableStringify(body ?? null))
    .digest('hex');
}

function pruneExpired(): void {
  const now = Date.now();
  for (const [k, rec] of completedStore.entries()) {
    if (rec.expiresAt <= now) {
      completedStore.delete(k);
    }
  }
  while (completedStore.size >= MAX_ENTRIES) {
    const oldest = completedStore.keys().next().value;
    if (!oldest) break;
    completedStore.delete(oldest);
  }
}

export function clearIdempotencyStore(): void {
  completedStore.clear();
  inFlightStore.clear();
}

export async function requireIdempotency(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const rawKey = req.header('idempotency-key')?.trim();
  if (!rawKey) {
    next();
    return;
  }

  if (!KEY_PATTERN.test(rawKey)) {
    next(
      AppError.badRequest(
        'অকার্যকর Idempotency-Key ফরম্যাট (৮ থেকে ১২৮ অক্ষরের নিরাপদ কী দিন)'
      )
    );
    return;
  }

  const shopId = req.auth?.shopId ?? 'anonymous';
  const userId = req.auth?.userId ?? 'anonymous';
  const cacheKey = `${shopId}:${userId}:${req.method}:${req.baseUrl}${req.path}:${rawKey}`;
  const requestHash = hashBody(req.body);

  const existing = completedStore.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) {
    if (existing.requestHash !== requestHash) {
      next(
        AppError.conflict(
          'একই Idempotency-Key ব্যবহার করে ভিন্ন তথ্য পাঠানো যাবে না'
        )
      );
      return;
    }
    res.setHeader('X-Idempotent-Replayed', 'true');
    res.status(existing.statusCode).json(existing.body);
    return;
  }

  const activePromise = inFlightStore.get(cacheKey);
  if (activePromise) {
    const firstOutcome = await activePromise;
    if (firstOutcome.requestHash !== requestHash) {
      next(
        AppError.conflict(
          'একই Idempotency-Key ব্যবহার করে ভিন্ন তথ্য পাঠানো যাবে না'
        )
      );
      return;
    }
    if (firstOutcome.succeeded) {
      res.setHeader('X-Idempotent-Replayed', 'true');
      res.status(firstOutcome.statusCode).json(firstOutcome.body);
      return;
    }
    // Prior attempt failed with error; allow clean retry.
  }

  let settled = false;
  let resolveFlight!: (result: InFlightResult) => void;
  const flightPromise = new Promise<InFlightResult>((resolve) => {
    resolveFlight = resolve;
  });
  inFlightStore.set(cacheKey, flightPromise);

  const finishFlight = (result: InFlightResult) => {
    if (settled) return;
    settled = true;
    inFlightStore.delete(cacheKey);
    resolveFlight(result);
  };

  const originalJson = res.json.bind(res);
  res.json = ((payload: unknown) => {
    const statusCode = res.statusCode || 200;
    const isSuccess = statusCode >= 200 && statusCode < 300;
    if (isSuccess) {
      pruneExpired();
      completedStore.set(cacheKey, {
        statusCode,
        body: payload,
        requestHash,
        expiresAt: Date.now() + TTL_MS,
      });
    }
    finishFlight({
      succeeded: isSuccess,
      statusCode,
      body: payload,
      requestHash,
    });
    return originalJson(payload);
  }) as Response['json'];

  const cleanupFailure = () => {
    finishFlight({
      succeeded: false,
      statusCode: res.statusCode || 500,
      body: undefined,
      requestHash,
    });
  };
  res.on('finish', cleanupFailure);
  res.on('close', cleanupFailure);

  next();
}
