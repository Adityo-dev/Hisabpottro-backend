import type { UserRole } from '@prisma/client';

import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { hashSecret } from '../../common/utils/crypto';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type { CreateUserInput, UpdateUserInput } from './users.schema';

const safeUserSelect = {
  id: true,
  shopId: true,
  fullName: true,
  phone: true,
  role: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const usersService = {
  async listUsers(
    shopId: string,
    page: number,
    limit: number,
    search?: string
  ) {
    const where = {
      shopId,
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: 'insensitive' as const } },
              { phone: { contains: search } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: [{ role: 'asc' }, { fullName: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: safeUserSelect,
      }),
    ]);

    return { items, meta: buildPaginationMeta(page, limit, total) };
  },

  async createUser(
    shopId: string,
    actorUserId: string,
    actorRole: UserRole,
    input: CreateUserInput,
    ipAddress?: string
  ) {
    if (
      (input.role === 'owner' || input.role === 'admin') &&
      actorRole !== 'owner'
    ) {
      throw AppError.forbidden('শুধুমাত্র দোকানের মালিক অ্যাডমিন বা মালিক যোগ করতে পারবেন');
    }

    const passwordHash = await hashSecret(input.password);
    const pinHash = await hashSecret(input.pin);

    return prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          shopId,
          fullName: input.fullName,
          phone: input.phone,
          role: input.role,
          passwordHash,
          pinHash,
        },
        select: safeUserSelect,
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: user.id,
        metadata: { role: input.role },
        ipAddress,
      });

      return user;
    });
  },

  async updateUser(
    shopId: string,
    actorUserId: string,
    actorRole: UserRole,
    targetUserId: string,
    input: UpdateUserInput,
    ipAddress?: string
  ) {
    const existing = await prisma.user.findFirst({
      where: { id: targetUserId, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('সদস্য পাওয়া যায়নি');
    }

    if (
      (existing.role === 'owner' ||
        input.role === 'owner' ||
        input.role === 'admin') &&
      actorRole !== 'owner'
    ) {
      throw AppError.forbidden('মালিক বা অ্যাডমিন রোল পরিবর্তনের অনুমতি নেই');
    }

    if (targetUserId === actorUserId && input.isActive === false) {
      throw AppError.badRequest('নিজের অ্যাকাউন্ট নিজে নিষ্ক্রিয় করা যাবে না');
    }

    if (
      existing.role === 'owner' &&
      (input.isActive === false || (input.role && input.role !== 'owner'))
    ) {
      const activeOwners = await prisma.user.count({
        where: { shopId, role: 'owner', isActive: true, deletedAt: null },
      });
      if (activeOwners <= 1) {
        throw AppError.badRequest('দোকানে অন্তত একজন সক্রিয় মালিক থাকা আবশ্যক');
      }
    }

    const shouldRevokeSessions =
      input.role !== undefined || input.isActive === false;

    return prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: {
          ...input,
          ...(shouldRevokeSessions ? { tokenVersion: { increment: 1 } } : {}),
        },
        select: safeUserSelect,
      });

      if (shouldRevokeSessions) {
        await tx.refreshToken.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'USER_UPDATED',
        entityType: 'user',
        entityId: targetUserId,
        ipAddress,
      });

      return updated;
    });
  },

  async deleteUser(
    shopId: string,
    actorUserId: string,
    targetUserId: string,
    ipAddress?: string
  ) {
    if (targetUserId === actorUserId) {
      throw AppError.badRequest('নিজের অ্যাকাউন্ট মুছে ফেলা যাবে না');
    }

    const existing = await prisma.user.findFirst({
      where: { id: targetUserId, shopId, deletedAt: null },
    });
    if (!existing) {
      throw AppError.notFound('সদস্য পাওয়া যায়নি');
    }
    if (existing.role === 'owner') {
      throw AppError.forbidden('মালিক অ্যাকাউন্ট মুছে ফেলা যাবে না');
    }

    await prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.user.update({
        where: { id: targetUserId },
        data: {
          deletedAt: now,
          isActive: false,
          tokenVersion: { increment: 1 },
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: targetUserId, revokedAt: null },
        data: { revokedAt: now },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'USER_DELETED',
        entityType: 'user',
        entityId: targetUserId,
        ipAddress,
      });
    });
  },
};
