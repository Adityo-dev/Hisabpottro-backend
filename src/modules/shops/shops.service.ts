import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { destroyCloudinaryAsset, envPrefixGuard } from './shops.utils';
import { prisma } from '../../config/prisma';
import type { UpdateShopInput, UpdateShopSettingsInput } from './shops.schema';

export const shopsService = {
  async getShopDetails(shopId: string) {
    const [
      shop,
      productsCount,
      salesCount,
      customersCount,
      purchasesCount,
      expensesCount,
    ] = await Promise.all([
      prisma.shop.findFirst({
        where: { id: shopId, deletedAt: null },
        include: { settings: true },
      }),
      prisma.product.count({ where: { shopId, deletedAt: null } }),
      prisma.sale.count({ where: { shopId, deletedAt: null } }),
      prisma.customer.count({ where: { shopId, deletedAt: null } }),
      prisma.purchase.count({ where: { shopId, deletedAt: null } }),
      prisma.expense.count({ where: { shopId, deletedAt: null } }),
    ]);
    if (!shop) {
      throw AppError.notFound('দোকানের তথ্য পাওয়া যায়নি');
    }
    return {
      ...shop,
      stats: {
        productsCount,
        salesCount,
        customersCount,
        purchasesCount,
        expensesCount,
      },
    };
  },

  async updateShop(
    shopId: string,
    actorUserId: string,
    input: UpdateShopInput,
    ipAddress?: string
  ) {
    const current = await prisma.shop.findFirst({
      where: { id: shopId, deletedAt: null },
    });
    if (!current) {
      throw AppError.notFound('দোকানের তথ্য পাওয়া যায়নি');
    }

    if (input.logoPublicId && !envPrefixGuard(shopId, input.logoPublicId)) {
      throw AppError.forbidden();
    }

    const updated = await prisma.$transaction(async (tx) => {
      const shop = await tx.shop.update({
        where: { id: shopId },
        data: input,
        include: { settings: true },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SHOP_UPDATED',
        entityType: 'shop',
        entityId: shopId,
        ipAddress,
      });
      return shop;
    });

    if (
      current.logoPublicId &&
      input.logoPublicId !== undefined &&
      input.logoPublicId !== current.logoPublicId
    ) {
      await destroyCloudinaryAsset(current.logoPublicId).catch(() => undefined);
    }

    return updated;
  },

  async updateSettings(
    shopId: string,
    actorUserId: string,
    input: UpdateShopSettingsInput,
    ipAddress?: string
  ) {
    const updated = await prisma.$transaction(async (tx) => {
      const settings = await tx.shopSettings.upsert({
        where: { shopId },
        create: { shopId, ...input },
        update: input,
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'SHOP_SETTINGS_UPDATED',
        entityType: 'shop_settings',
        entityId: settings.id,
        ipAddress,
      });
      return settings;
    });
    return updated;
  },

  async listAuditLogs(shopId: string, page: number, limit: number) {
    const where = { shopId };
    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          actor: {
            select: { id: true, fullName: true, role: true },
          },
        },
      }),
    ]);

    return { items, meta: buildPaginationMeta(page, limit, total) };
  },
};
