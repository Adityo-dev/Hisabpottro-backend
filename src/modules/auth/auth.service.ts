import crypto from 'node:crypto';
import type { UserRole } from '@prisma/client';
import { addDays } from 'date-fns';
import jwt from 'jsonwebtoken';

import { ROLE_PERMISSIONS } from '../../common/constants/permissions';
import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  generateSecureToken,
  hashOpaqueToken,
  hashSecret,
  verifySecret,
} from '../../common/utils/crypto';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import type {
  ChangeCredentialsInput,
  LoginPasswordInput,
  LoginPinInput,
  LogoutInput,
  RefreshTokenInput,
  RegisterShopInput,
} from './auth.schema';

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;

const DEFAULT_EXPENSE_CATEGORIES = [
  'দোকান ভাড়া',
  'বিদ্যুৎ ও গ্যাস বিল',
  'কর্মচারী বেতন',
  'পরিবহন ও ভ্যান ভাড়া',
  'চা-নাস্তা ও আপ্যায়ন',
] as const;

function signAccessToken(params: {
  readonly userId: string;
  readonly shopId: string;
  readonly role: UserRole;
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
      issuer: 'hisabpottro-api',
      audience: 'hisabpottro-client',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    }
  );
}

const safeUserSelect = {
  id: true,
  shopId: true,
  fullName: true,
  phone: true,
  role: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const safeShopSelect = {
  id: true,
  name: true,
  businessType: true,
  phone: true,
  address: true,
  currencyCode: true,
  logoUrl: true,
  createdAt: true,
  updatedAt: true,
} as const;

async function issueSessionTokens(params: {
  readonly userId: string;
  readonly shopId: string;
  readonly role: UserRole;
  readonly tokenVersion: number;
  readonly deviceInfo?: string;
  readonly familyId?: string;
}) {
  const accessToken = signAccessToken(params);
  const rawRefreshToken = generateSecureToken(48);
  const tokenHash = hashOpaqueToken(rawRefreshToken);
  const familyId = params.familyId ?? crypto.randomUUID();
  const expiresAt = addDays(new Date(), env.JWT_REFRESH_EXPIRES_DAYS);

  await prisma.refreshToken.create({
    data: {
      userId: params.userId,
      tokenHash,
      familyId,
      deviceInfo: params.deviceInfo ?? null,
      expiresAt,
    },
  });

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    expiresAt: expiresAt.toISOString(),
  };
}

export const authService = {
  async registerShop(input: RegisterShopInput, ipAddress?: string) {
    const passwordHash = await hashSecret(input.password);
    const pinHash = await hashSecret(input.pin);

    const created = await prisma.$transaction(async (tx) => {
      const shop = await tx.shop.create({
        data: {
          name: input.shopName,
          businessType: input.businessType,
          phone: input.shopPhone,
          address: input.address,
        },
        select: safeShopSelect,
      });

      const settings = await tx.shopSettings.create({
        data: { shopId: shop.id },
      });

      for (const name of DEFAULT_EXPENSE_CATEGORIES) {
        await tx.expenseCategory.create({
          data: { shopId: shop.id, name },
        });
      }

      const user = await tx.user.create({
        data: {
          shopId: shop.id,
          fullName: input.ownerName,
          phone: input.ownerPhone,
          role: 'owner',
          passwordHash,
          pinHash,
        },
        select: {
          ...safeUserSelect,
          tokenVersion: true,
        },
      });

      await recordAuditLog(tx, {
        shopId: shop.id,
        actorUserId: user.id,
        action: 'SHOP_REGISTERED',
        entityType: 'shop',
        entityId: shop.id,
        ipAddress,
      });

      return { shop, settings, user };
    });

    const tokens = await issueSessionTokens({
      userId: created.user.id,
      shopId: created.shop.id,
      role: created.user.role,
      tokenVersion: created.user.tokenVersion,
      deviceInfo: input.deviceInfo,
    });

    return {
      user: {
        id: created.user.id,
        shopId: created.user.shopId,
        fullName: created.user.fullName,
        phone: created.user.phone,
        role: created.user.role,
        isActive: created.user.isActive,
        createdAt: created.user.createdAt,
        updatedAt: created.user.updatedAt,
      },
      shop: created.shop,
      settings: created.settings,
      permissions: ROLE_PERMISSIONS[created.user.role],
      tokens,
    };
  },

  async loginWithCredentials(
    mode: 'password' | 'pin',
    input: LoginPasswordInput | LoginPinInput,
    ipAddress?: string
  ) {
    const candidates = await prisma.user.findMany({
      where: {
        phone: input.phone,
        deletedAt: null,
        isActive: true,
        ...(input.shopId ? { shopId: input.shopId } : {}),
        shop: { deletedAt: null },
      },
      include: {
        shop: { select: safeShopSelect },
      },
    });

    if (candidates.length === 0) {
      throw AppError.unauthorized('মোবাইল নম্বর বা পাসওয়ার্ড/পিন সঠিক নয়');
    }

    const secret =
      mode === 'password'
        ? (input as LoginPasswordInput).password
        : (input as LoginPinInput).pin;

    const now = new Date();
    const matched: typeof candidates = [];

    for (const candidate of candidates) {
      if (candidate.lockedUntil && candidate.lockedUntil > now) {
        if (candidates.length === 1) {
          throw AppError.locked(
            'বারবার ভুল চেষ্টার কারণে অ্যাকাউন্টটি সাময়িকভাবে লক রয়েছে — কিছুক্ষণ পর চেষ্টা করুন'
          );
        }
        continue;
      }

      const targetHash =
        mode === 'password' ? candidate.passwordHash : candidate.pinHash;
      const ok = await verifySecret(secret, targetHash);

      if (ok) {
        matched.push(candidate);
      } else {
        const nextAttempts = candidate.failedPinAttempts + 1;
        const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
        await prisma.user.update({
          where: { id: candidate.id },
          data: {
            failedPinAttempts: shouldLock ? 0 : nextAttempts,
            lockedUntil: shouldLock
              ? new Date(now.getTime() + LOCK_DURATION_MINUTES * 60_000)
              : null,
          },
        });
      }
    }

    if (matched.length === 0) {
      throw AppError.unauthorized('মোবাইল নম্বর বা পাসওয়ার্ড/পিন সঠিক নয়');
    }

    if (matched.length > 1 && !input.shopId) {
      return {
        requiresShopSelection: true as const,
        shops: matched.map((u) => ({
          shopId: u.shop.id,
          shopName: u.shop.name,
          role: u.role,
        })),
      };
    }

    const account = matched[0]!;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: account.id },
        data: {
          failedPinAttempts: 0,
          lockedUntil: null,
          lastLoginAt: now,
        },
      });
      await recordAuditLog(tx, {
        shopId: account.shopId,
        actorUserId: account.id,
        action: mode === 'password' ? 'LOGIN_PASSWORD' : 'LOGIN_PIN',
        entityType: 'user',
        entityId: account.id,
        ipAddress,
      });
    });

    const tokens = await issueSessionTokens({
      userId: account.id,
      shopId: account.shopId,
      role: account.role,
      tokenVersion: account.tokenVersion,
      deviceInfo: input.deviceInfo,
    });

    return {
      requiresShopSelection: false as const,
      user: {
        id: account.id,
        shopId: account.shopId,
        fullName: account.fullName,
        phone: account.phone,
        role: account.role,
        isActive: account.isActive,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
      },
      shop: account.shop,
      permissions: ROLE_PERMISSIONS[account.role],
      tokens,
    };
  },

  async refreshSession(input: RefreshTokenInput) {
    const tokenHash = hashOpaqueToken(input.refreshToken);
    const existing = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            shop: { select: { id: true, deletedAt: true } },
          },
        },
      },
    });

    if (!existing) {
      throw AppError.unauthorized('রিফ্রেশ টোকেন সঠিক নয়');
    }

    if (existing.revokedAt) {
      await prisma.refreshToken.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw AppError.unauthorized('টোকেন নিরাপত্তা ঝুঁকির কারণে সেশন বাতিল হয়েছে');
    }

    if (
      existing.expiresAt < new Date() ||
      existing.user.deletedAt !== null ||
      !existing.user.isActive ||
      existing.user.shop.deletedAt !== null
    ) {
      throw AppError.unauthorized('সেশন মেয়াদোত্তীর্ণ হয়েছে — পুনরায় লগইন করুন');
    }

    await prisma.refreshToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });

    const tokens = await issueSessionTokens({
      userId: existing.user.id,
      shopId: existing.user.shopId,
      role: existing.user.role,
      tokenVersion: existing.user.tokenVersion,
      deviceInfo: input.deviceInfo,
      familyId: existing.familyId,
    });

    return { tokens };
  },

  async logout(userId: string, input: LogoutInput) {
    const now = new Date();
    if (input.allDevices) {
      await prisma.$transaction([
        prisma.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now },
        }),
        prisma.user.update({
          where: { id: userId },
          data: { tokenVersion: { increment: 1 } },
        }),
      ]);
      return;
    }

    if (input.refreshToken) {
      const tokenHash = hashOpaqueToken(input.refreshToken);
      await prisma.refreshToken.updateMany({
        where: { userId, tokenHash, revokedAt: null },
        data: { revokedAt: now },
      });
    }
  },

  async getSessionProfile(userId: string, shopId: string) {
    const user = await prisma.user.findFirst({
      where: { id: userId, shopId, deletedAt: null, isActive: true },
      select: safeUserSelect,
    });
    const shop = await prisma.shop.findFirst({
      where: { id: shopId, deletedAt: null },
      select: {
        ...safeShopSelect,
        settings: true,
      },
    });
    if (!user || !shop) {
      throw AppError.unauthorized();
    }
    return {
      user,
      shop,
      permissions: ROLE_PERMISSIONS[user.role],
    };
  },

  async changeCredentials(
    userId: string,
    shopId: string,
    input: ChangeCredentialsInput,
    ipAddress?: string
  ) {
    const user = await prisma.user.findFirst({
      where: { id: userId, shopId, deletedAt: null, isActive: true },
    });
    if (!user) {
      throw AppError.unauthorized();
    }

    const ok = await verifySecret(input.currentPassword, user.passwordHash);
    if (!ok) {
      throw AppError.unauthorized('বর্তমান পাসওয়ার্ড সঠিক নয়');
    }

    const passwordHash = input.newPassword
      ? await hashSecret(input.newPassword)
      : undefined;
    const pinHash = input.newPin ? await hashSecret(input.newPin) : undefined;

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          ...(passwordHash ? { passwordHash } : {}),
          ...(pinHash ? { pinHash } : {}),
          tokenVersion: { increment: 1 },
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId: user.id,
        action: 'CREDENTIALS_UPDATED',
        entityType: 'user',
        entityId: user.id,
        ipAddress,
      });
    });
  },
};
