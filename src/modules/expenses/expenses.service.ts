import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import {
  type ExtendedDatePreset,
  getPresetDateRange,
  resolveDateRange,
} from '../../common/utils/dateRange.utils';
import { parseOptionalExpiryDate } from '../../common/utils/invoice.utils';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { prisma } from '../../config/prisma';
import type {
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  ExpensesOverviewQueryInput,
  ExpensesQueryInput,
  UpdateExpenseInput,
} from './expenses.schema';

export const expensesService = {
  async listCategories(shopId: string, preset?: ExtendedDatePreset) {
    const range = preset ? getPresetDateRange(preset) : null;

    const [categories, grouped] = await Promise.all([
      prisma.expenseCategory.findMany({
        where: { shopId, deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      prisma.expense.groupBy({
        by: ['categoryId'],
        where: {
          shopId,
          deletedAt: null,
          ...(range ? { spentAt: { gte: range.start, lte: range.end } } : {}),
        },
        _sum: { amountPaisa: true },
        _count: { _all: true },
      }),
    ]);

    const aggMap = new Map<
      string,
      { totalAmountPaisa: number; expenseCount: number }
    >();
    for (const row of grouped) {
      aggMap.set(row.categoryId, {
        totalAmountPaisa: row._sum.amountPaisa ?? 0,
        expenseCount: row._count._all,
      });
    }

    return categories
      .map((cat) => {
        const stats = aggMap.get(cat.id) ?? {
          totalAmountPaisa: 0,
          expenseCount: 0,
        };
        return {
          ...cat,
          totalAmountPaisa: stats.totalAmountPaisa,
          expenseCount: stats.expenseCount,
        };
      })
      .sort(
        (a, b) =>
          b.totalAmountPaisa - a.totalAmountPaisa ||
          a.name.localeCompare(b.name)
      );
  },

  async getSummaryByRange(
    shopId: string,
    options: {
      readonly preset?: ExtendedDatePreset;
      readonly startDate?: string | null;
      readonly endDate?: string | null;
      readonly categoryQuery?: string;
      readonly limit?: number;
    } = {}
  ) {
    const { start, end } = resolveDateRange({
      preset: options.preset ?? 'month',
      startDate: options.startDate,
      endDate: options.endDate,
    });
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 25);

    const expenses = await prisma.expense.findMany({
      where: {
        shopId,
        deletedAt: null,
        spentAt: { gte: start, lte: end },
      },
      orderBy: [{ spentAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        category: { select: { id: true, name: true } },
      },
    });

    const q = options.categoryQuery?.trim().toLowerCase();
    const filtered = q
      ? expenses.filter(
          (e) =>
            e.category.name.toLowerCase().includes(q) ||
            e.title.toLowerCase().includes(q)
        )
      : expenses;

    const categoryMap = new Map<
      string,
      {
        categoryId: string;
        categoryName: string;
        totalAmountPaisa: number;
        expenseCount: number;
      }
    >();
    let totalAmountPaisa = 0;

    for (const exp of filtered) {
      totalAmountPaisa += exp.amountPaisa;
      const existing = categoryMap.get(exp.categoryId);
      if (existing) {
        existing.totalAmountPaisa += exp.amountPaisa;
        existing.expenseCount += 1;
      } else {
        categoryMap.set(exp.categoryId, {
          categoryId: exp.categoryId,
          categoryName: exp.category.name,
          totalAmountPaisa: exp.amountPaisa,
          expenseCount: 1,
        });
      }
    }

    const categories = Array.from(categoryMap.values()).sort(
      (a, b) =>
        b.totalAmountPaisa - a.totalAmountPaisa ||
        a.categoryName.localeCompare(b.categoryName)
    );

    return {
      range: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
      },
      totalAmountPaisa,
      expenseCount: filtered.length,
      categories,
      recentExpenses: filtered.slice(0, limit).map((e) => ({
        id: e.id,
        title: e.title,
        amountPaisa: e.amountPaisa,
        paymentMethod: e.paymentMethod,
        categoryName: e.category.name,
        spentAt: e.spentAt.toISOString(),
      })),
    };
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
      return { ...cat, totalAmountPaisa: 0, expenseCount: 0 };
    });
  },

  async deleteCategory(
    shopId: string,
    actorUserId: string,
    categoryId: string,
    ipAddress?: string
  ) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.expenseCategory.findFirst({
        where: { id: categoryId, shopId, deletedAt: null },
      });
      if (!existing) {
        throw AppError.notFound('খরচের খাত পাওয়া যায়নি');
      }

      const usageCount = await tx.expense.count({
        where: { shopId, categoryId, deletedAt: null },
      });
      if (usageCount > 0) {
        throw AppError.conflict(
          'এই খাতে খরচের হিসাব রয়েছে, তাই মুছা যাবে না'
        );
      }

      await tx.expenseCategory.update({
        where: { id: categoryId },
        data: { deletedAt: new Date() },
      });

      await recordAuditLog(tx, {
        shopId,
        actorUserId,
        action: 'EXPENSE_CATEGORY_DELETED',
        entityType: 'expense_category',
        entityId: categoryId,
        ipAddress,
      });
    });
  },

  async getOverview(shopId: string, query: ExpensesOverviewQueryInput) {
    const range = getPresetDateRange(query.preset);
    const search = query.search?.trim();

    const [categories, allPeriodExpenses] = await Promise.all([
      this.listCategories(shopId, query.preset),
      prisma.expense.findMany({
        where: {
          shopId,
          deletedAt: null,
          spentAt: { gte: range.start, lte: range.end },
        },
        orderBy: { spentAt: 'desc' },
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    const totalAmountPaisa = allPeriodExpenses.reduce(
      (sum, item) => sum + item.amountPaisa,
      0
    );
    const topCategory =
      categories.find((cat) => cat.totalAmountPaisa > 0) ?? null;

    const searchLower = search?.toLowerCase() ?? '';
    const items = allPeriodExpenses
      .map((item) => ({
        ...item,
        categoryName: item.category.name,
      }))
      .filter((item) => {
        if (query.categoryId && item.categoryId !== query.categoryId) {
          return false;
        }
        if (!searchLower) return true;
        return (
          item.title.toLowerCase().includes(searchLower) ||
          item.categoryName.toLowerCase().includes(searchLower) ||
          (item.note?.toLowerCase().includes(searchLower) ?? false)
        );
      });

    return {
      preset: query.preset,
      totalAmountPaisa,
      expenseCount: allPeriodExpenses.length,
      topCategoryName: topCategory?.name ?? null,
      topCategoryAmountPaisa: topCategory?.totalAmountPaisa ?? 0,
      categories,
      items,
    };
  },

  async listExpenses(shopId: string, query: ExpensesQueryInput) {
    const range = query.preset ? getPresetDateRange(query.preset) : null;
    const where = {
      shopId,
      deletedAt: null,
      ...(range ? { spentAt: { gte: range.start, lte: range.end } } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' as const } },
              {
                category: {
                  name: { contains: query.search, mode: 'insensitive' as const },
                },
              },
              { note: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        orderBy: { spentAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    return { items, meta: buildPaginationMeta(query.page, query.limit, total) };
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

      const spentAt = parseOptionalExpiryDate(input.spentAt) ?? new Date();
      const expense = await tx.expense.create({
        data: {
          shopId,
          categoryId: input.categoryId,
          title: input.title,
          amountPaisa: input.amountPaisa,
          paymentMethod: input.paymentMethod,
          note: input.note?.trim() || null,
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

      if (input.categoryId !== undefined) {
        const category = await tx.expenseCategory.findFirst({
          where: { id: input.categoryId, shopId, deletedAt: null },
        });
        if (!category) {
          throw AppError.badRequest('খরচের ক্যাটাগরি সঠিক নয়');
        }
      }

      const parsedSpentAt =
        input.spentAt !== undefined
          ? parseOptionalExpiryDate(input.spentAt) ?? undefined
          : undefined;

      const updated = await tx.expense.update({
        where: { id: expenseId },
        data: {
          ...(input.categoryId !== undefined
            ? { categoryId: input.categoryId }
            : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.amountPaisa !== undefined
            ? { amountPaisa: input.amountPaisa }
            : {}),
          ...(input.paymentMethod !== undefined
            ? { paymentMethod: input.paymentMethod }
            : {}),
          ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
          ...(parsedSpentAt ? { spentAt: parsedSpentAt } : {}),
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
          ...(parsedSpentAt ? { entryAt: parsedSpentAt } : {}),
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
