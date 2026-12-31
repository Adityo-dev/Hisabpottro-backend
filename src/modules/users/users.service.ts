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

  async getUserDetail(shopId: string, targetUserId: string) {
    const user = await prisma.user.findFirst({
      where: { id: targetUserId, shopId, deletedAt: null },
      select: {
        ...safeUserSelect,
        shop: { select: { name: true } },
      },
    });
    if (!user) {
      throw AppError.notFound('সদস্য পাওয়া যায়নি');
    }

    const [
      totalSalesCount,
      totalPurchasesCount,
      totalExpensesCount,
      recentSales,
      recentPurchases,
      recentExpenses,
      recentMovements,
    ] = await Promise.all([
      prisma.sale.count({ where: { shopId, soldBy: targetUserId, deletedAt: null } }),
      prisma.purchase.count({
        where: { shopId, purchasedBy: targetUserId, deletedAt: null },
      }),
      prisma.expense.count({
        where: { shopId, recordedBy: targetUserId, deletedAt: null },
      }),
      prisma.sale.findMany({
        where: { shopId, soldBy: targetUserId, deletedAt: null },
        orderBy: { soldAt: 'desc' },
        take: 10,
        select: { id: true, invoiceNo: true, grandTotalPaisa: true, soldAt: true },
      }),
      prisma.purchase.findMany({
        where: { shopId, purchasedBy: targetUserId, deletedAt: null },
        orderBy: { purchasedAt: 'desc' },
        take: 8,
        select: {
          id: true,
          invoiceNo: true,
          grandTotalPaisa: true,
          purchasedAt: true,
        },
      }),
      prisma.expense.findMany({
        where: { shopId, recordedBy: targetUserId, deletedAt: null },
        orderBy: { spentAt: 'desc' },
        take: 8,
        select: { id: true, title: true, amountPaisa: true, spentAt: true },
      }),
      prisma.stockMovement.findMany({
        where: { shopId, createdBy: targetUserId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true,
          quantityDelta: true,
          createdAt: true,
          product: { select: { name: true } },
        },
      }),
    ]);

    const activities = [
      ...recentSales.map((s) => ({
        id: `sale-${s.id}`,
        kind: 'sale' as const,
        title: `বিক্রি চালান ${s.invoiceNo}`,
        subtitle: 'বিক্রয় রেকর্ড',
        amountPaisa: s.grandTotalPaisa,
        occurredAt: s.soldAt.toISOString(),
      })),
      ...recentPurchases.map((p) => ({
        id: `purchase-${p.id}`,
        kind: 'purchase' as const,
        title: `ক্রয় চালান ${p.invoiceNo}`,
        subtitle: 'ক্রয় এন্ট্রি',
        amountPaisa: p.grandTotalPaisa,
        occurredAt: p.purchasedAt.toISOString(),
      })),
      ...recentExpenses.map((e) => ({
        id: `expense-${e.id}`,
        kind: 'expense' as const,
        title: e.title,
        subtitle: 'দোকানের খরচ',
        amountPaisa: e.amountPaisa,
        occurredAt: e.spentAt.toISOString(),
      })),
      ...recentMovements.map((m) => ({
        id: `stock-${m.id}`,
        kind: 'stock' as const,
        title: m.product.name,
        subtitle: `স্টক কার্যক্রম (${Number(m.quantityDelta) >= 0 ? 'জমা' : 'বের'})`,
        amountPaisa: null,
        occurredAt: m.createdAt.toISOString(),
      })),
    ]
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 20);

    return {
      member: {
        id: user.id,
        shopId: user.shopId,
        shopName: user.shop.name,
        fullName: user.fullName,
        phone: user.phone,
        role: user.role,
        isActive: user.isActive,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      totalSalesCount,
      totalPurchasesCount,
      totalExpensesCount,
      activities,
    };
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

    const existingPhone = await prisma.user.findFirst({
      where: { shopId, phone: input.phone, deletedAt: null },
      select: { id: true },
    });
    if (existingPhone) {
      throw AppError.conflict(
        'এই মোবাইল নম্বরে ইতিমধ্যে একজন সদস্য নিবন্ধিত আছেন'
      );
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

    if (input.phone && input.phone !== existing.phone) {
      const duplicatePhone = await prisma.user.findFirst({
        where: {
          shopId,
          phone: input.phone,
          id: { not: targetUserId },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (duplicatePhone) {
        throw AppError.conflict(
          'এই মোবাইল নম্বরটি অন্য সদস্যের অ্যাকাউন্টে ব্যবহৃত হচ্ছে'
        );
      }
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

    const passwordHash = input.password
      ? await hashSecret(input.password)
      : undefined;
    const pinHash = input.pin ? await hashSecret(input.pin) : undefined;

    const shouldRevokeSessions =
      input.role !== undefined ||
      input.isActive === false ||
      passwordHash !== undefined ||
      pinHash !== undefined;

    return prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: {
          ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(passwordHash ? { passwordHash } : {}),
          ...(pinHash ? { pinHash } : {}),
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
