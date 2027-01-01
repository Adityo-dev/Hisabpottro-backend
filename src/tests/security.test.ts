import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    $connect: vi.fn(),
    $disconnect: vi.fn(),
    $transaction: vi.fn(),
    user: {
      findFirst: vi.fn(),
    },
    cashbookEntry: {
      create: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  },
}));

vi.mock('../config/prisma', () => ({
  prisma: prismaMock,
  disconnectPrisma: vi.fn(),
}));

import { createApp } from '../app';
import { clearIdempotencyStore } from '../common/middleware/idempotency';
import { env } from '../config/env';

function signTestAccessToken(params: {
  readonly userId: string;
  readonly shopId: string;
  readonly role: 'owner' | 'admin' | 'manager' | 'cashier' | 'staff';
  readonly tokenVersion: number;
}): string {
  return jwt.sign(
    {
      sub: params.userId,
      sid: params.shopId,
      role: params.role,
      tv: params.tokenVersion,
      type: 'access',
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '15m',
      issuer: 'hisabpottro-api',
      audience: 'hisabpottro-client',
    }
  );
}

describe('Security, Authentication, RBAC & Validation Middleware', () => {
  const app = createApp();
  const shopId = '11111111-1111-4111-8111-111111111111';
  const userId = '10000000-0000-4000-8000-000000000099';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sets hardened security headers and omits X-Powered-By', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([1]);
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.body.success).toBe(true);
  });

  it('rejects unauthenticated requests to protected modules with 401', async () => {
    const protectedEndpoints = [
      '/api/v1/products',
      '/api/v1/sales',
      '/api/v1/customers',
      '/api/v1/suppliers',
      '/api/v1/reports/dashboard',
    ];

    for (const url of protectedEndpoints) {
      const res = await request(app).get(url);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }

    const mediaRes = await request(app)
      .post('/api/v1/media/upload-signature')
      .send({ entity: 'products' });
    expect(mediaRes.status).toBe(401);
  });

  it('returns 404 NOT_FOUND for unknown API paths without triggering auth middleware', async () => {
    const res = await request(app).get('/api/v1/nonexistent-endpoint');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('rejects mass-assignment extra keys and malformed JSON payloads', async () => {
    const extraFieldRes = await request(app).post('/api/v1/auth/login').send({
      phone: '01711112233',
      password: 'Password123',
      role: 'owner',
    });
    expect(extraFieldRes.status).toBe(422);
    expect(extraFieldRes.body.error.code).toBe('VALIDATION_ERROR');

    const malformedJsonRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"phone":');
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.body.error.code).toBe('BAD_REQUEST');
  });

  it('blocks disallowed CORS origins safely without exposing stack traces', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted-origin.example.com');

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(res.body.error.stack).toBeUndefined();
  });

  it('enforces RBAC permissions and denies staff access to owner/manager routes', async () => {
    prismaMock.user.findFirst.mockResolvedValue({
      id: userId,
      shopId,
      role: 'staff',
      tokenVersion: 0,
    });

    const staffToken = signTestAccessToken({
      userId,
      shopId,
      role: 'staff',
      tokenVersion: 0,
    });

    const usersRes = await request(app)
      .get('/api/v1/users')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(usersRes.status).toBe(403);
    expect(usersRes.body.error.code).toBe('FORBIDDEN');

    const reportRes = await request(app)
      .get('/api/v1/reports/dashboard')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(reportRes.status).toBe(403);
    expect(reportRes.body.error.code).toBe('FORBIDDEN');
  });

  it('immediately invalidates access tokens when tokenVersion increases', async () => {
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: userId,
      shopId,
      role: 'owner',
      tokenVersion: 2,
    });

    const staleToken = signTestAccessToken({
      userId,
      shopId,
      role: 'owner',
      tokenVersion: 1,
    });

    const res = await request(app)
      .get('/api/v1/shop')
      .set('Authorization', `Bearer ${staleToken}`);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('blocks deleting Cloudinary assets outside the authenticated shop folder', async () => {
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: userId,
      shopId,
      role: 'owner',
      tokenVersion: 0,
    });

    const ownerToken = signTestAccessToken({
      userId,
      shopId,
      role: 'owner',
      tokenVersion: 0,
    });

    const otherShopId = '22222222-2222-4222-8222-222222222222';
    const res = await request(app)
      .delete('/api/v1/media/asset')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        publicId: `hisabpottro/${otherShopId}/products/stolen-image`,
      });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('enforces Idempotency-Key replay, payload conflict check, format validation, and tenant scoping', async () => {
    clearIdempotencyStore();
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock)
    );
    prismaMock.user.findFirst.mockResolvedValue({
      id: userId,
      shopId,
      role: 'owner',
      tokenVersion: 0,
    });
    prismaMock.cashbookEntry.create.mockResolvedValue({
      id: 'cb-idem-1',
      shopId,
      entryType: 'CASH_IN',
      paymentMethod: 'cash',
      amountPaisa: 50000,
      categoryLabel: 'ক্যাশ ইন',
      note: null,
      entryAt: new Date('2027-01-01T10:00:00.000Z'),
    });

    const ownerToken = signTestAccessToken({
      userId,
      shopId,
      role: 'owner',
      tokenVersion: 0,
    });
    const idemKey = 'idem-cashbook-12345678';
    const payload = {
      entryType: 'CASH_IN',
      paymentMethod: 'cash',
      amountPaisa: 50000,
      categoryLabel: 'ক্যাশ ইন',
    };

    const first = await request(app)
      .post('/api/v1/cashbook')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(first.status).toBe(201);
    expect(first.headers['x-idempotent-replayed']).toBeUndefined();
    expect(prismaMock.cashbookEntry.create).toHaveBeenCalledTimes(1);

    const replay = await request(app)
      .post('/api/v1/cashbook')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(replay.status).toBe(201);
    expect(replay.headers['x-idempotent-replayed']).toBe('true');
    expect(replay.body.data.id).toBe('cb-idem-1');
    expect(prismaMock.cashbookEntry.create).toHaveBeenCalledTimes(1);

    const conflict = await request(app)
      .post('/api/v1/cashbook')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ ...payload, amountPaisa: 99900 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');

    const badFormat = await request(app)
      .post('/api/v1/cashbook')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', 'bad')
      .send(payload);
    expect(badFormat.status).toBe(400);

    const otherShopId = '22222222-2222-4222-8222-222222222222';
    const otherUserId = '20000000-0000-4000-8000-000000000099';
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: otherUserId,
      shopId: otherShopId,
      role: 'owner',
      tokenVersion: 0,
    });
    prismaMock.cashbookEntry.create.mockResolvedValueOnce({
      id: 'cb-idem-other-shop',
      shopId: otherShopId,
      entryType: 'CASH_IN',
      paymentMethod: 'cash',
      amountPaisa: 50000,
      categoryLabel: 'ক্যাশ ইন',
      note: null,
      entryAt: new Date('2027-01-01T10:00:00.000Z'),
    });
    const otherShopToken = signTestAccessToken({
      userId: otherUserId,
      shopId: otherShopId,
      role: 'owner',
      tokenVersion: 0,
    });
    const otherShopRes = await request(app)
      .post('/api/v1/cashbook')
      .set('Authorization', `Bearer ${otherShopToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(otherShopRes.status).toBe(201);
    expect(otherShopRes.body.data.id).toBe('cb-idem-other-shop');
    expect(prismaMock.cashbookEntry.create).toHaveBeenCalledTimes(2);
  });
});
