import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  UpdateExpenseInput,
} from './expenses.schema';

export const expensesService = {
  async listCategories(shopId: string) {
    return prisma.expenseCategory.findMany({
      where: { shopId, deletedAt: null },
      orderBy: { name: 'asc' },
    });
  },

  async createCategory(
    shopId: string,
    actorUserId: string,
    input: CreateExpenseCategoryInput
  ) {
    return prisma.$transaction(async (tx) => {
      const cat = await tx.expenseCategory.create({
        data: { shopId, name: input.name },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'EXPENSE_CATEGORY_CREATED',
        entityType: 'expense_category',
        entityId: cat.id,
      });
      return cat;
    });
  },

  async listExpenses(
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
              { title: { contains: search, mode: 'insensitive' as const } },
              {
                category: {
                  name: { contains: search, mode: 'insensitive' as const },
                },
              },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        orderBy: { spentAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    return { items, meta: buildPaginationMeta(page, limit, total) };
  },

  async createExpense(
    shopId: string,
    actorUserId: string,
    input: CreateExpenseInput,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const category = await tx.expenseCategory.findFirst({
        where: { id: input.categoryId, shopId, deletedAt: null },
      });
      if (!category) {
        throw AppError.badRequest('খরচের ক্যাটাগরি সঠিক নয়');
      }

      const spentAt = input.spentAt ? new Date(input.spentAt) : new Date();
      const expense = await tx.expense.create({
        data: {
          shopId,
          categoryId: input.categoryId,
          title: input.title,
          amountPaisa: input.amountPaisa,
          paymentMethod: input.paymentMethod,
          note: input.note ?? null,
          spentAt,
          recordedBy: actorUserId,
        },
        include: { category: { select: { id: true, name: true } } },
      });

      await tx.cashbookEntry.create({
        data: {
          shopId,
          entryType: 'CASH_OUT',
          paymentMethod: input.paymentMethod,
          amountPaisa: input.amountPaisa,
          categoryLabel: 'দোকানের খরচ',
          referenceType: 'expense',
          referenceId: expense.id,
          note: input.title,
          entryAt: spentAt,
          recordedBy: actorUserId,
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'EXPENSE_CREATED',
        entityType: 'expense',
        entityId: expense.id,
        metadata: { amountPaisa: input.amountPaisa },
        ipAddress,
      });

      return expense;
    });
  },

  async updateExpense(
    shopId: string,
    actorUserId: string,
    expenseId: string,
    input: UpdateExpenseInput
  ) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.expense.findFirst({
        where: { id: expenseId, shopId, deletedAt: null },
      });
      if (!existing) {
        throw AppError.notFound('খরচ পাওয়া যায়নি');
      }

      const updated = await tx.expense.update({
        where: { id: expenseId },
        data: {
          ...input,
          ...(input.spentAt ? { spentAt: new Date(input.spentAt) } : {}),
        },
        include: { category: { select: { id: true, name: true } } },
      });

      await tx.cashbookEntry.updateMany({
        where: {
          shopId,
          referenceType: 'expense',
          referenceId: expenseId,
          deletedAt: null,
        },
        data: {
          ...(input.amountPaisa !== undefined
            ? { amountPaisa: input.amountPaisa }
            : {}),
          ...(input.paymentMethod !== undefined
            ? { paymentMethod: input.paymentMethod }
            : {}),
          ...(input.title !== undefined ? { note: input.title } : {}),
          ...(input.spentAt ? { entryAt: new Date(input.spentAt) } : {}),
        },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'EXPENSE_UPDATED',
        entityType: 'expense',
        entityId: expenseId,
      });

      return updated;
    });
  },

  async deleteExpense(
    shopId: string,
    actorUserId: string,
    expenseId: string,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.expense.findFirst({
        where: { id: expenseId, shopId, deletedAt: null },
      });
      if (!existing) {
        throw AppError.notFound('খরচ পাওয়া যায়নি');
      }

      const now = new Date();
      await tx.expense.update({
        where: { id: expenseId },
        data: { deletedAt: now },
      });
      await tx.cashbookEntry.updateMany({
        where: {
          shopId,
          referenceType: 'expense',
          referenceId: expenseId,
          deletedAt: null,
        },
        data: { deletedAt: now },
      });
      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'EXPENSE_DELETED',
        entityType: 'expense',
        entityId: expenseId,
        ipAddress,
      });
    });
  },
};
