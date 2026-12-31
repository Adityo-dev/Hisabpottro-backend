import type { UserRole } from '@prisma/client';
import { addDays, format } from 'date-fns';

import { hasPermission } from '../../common/constants/permissions';
import { AppError } from '../../common/errors/AppError';
import { recordAuditLog } from '../../common/utils/audit';
import { getDhakaDateContext } from '../../common/utils/dateRange.utils';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { cashbookService } from '../cashbook/cashbook.service';
import { expensesService } from '../expenses/expenses.service';
import { inventoryService } from '../inventory/inventory.service';
import { partiesService } from '../parties/parties.service';
import { productsService } from '../products/products.service';
import { reportsService } from '../reports/reports.service';
import {
  buildPendingProposal,
  formatDhakaDate,
  formatPaisa,
  formatQty,
  METHOD_LABELS,
  PRESET_LABELS,
  requireIntentPermission,
  scoreNameMatch,
  type ShopVoicePreloadedData,
  toBnDigits,
  type VoiceInterpretResult,
} from './voice.helpers';
import {
  interpretWithGemini,
  parseVoiceCommandDeterministic,
  type ParsedVoiceIntent,
} from './voice.nlu';
import {
  type ExecuteVoiceInput,
  type InterpretVoiceInput,
  type SpeakVoiceInput,
  VOICE_INTENTS,
} from './voice.schema';
import { createVoiceToolExecutor } from './voice.tools';
import {
  formatTextForHumanSpeech,
  synthesizeSpeechWithGemini,
} from './voice.tts';

export type { VoiceInterpretResult, VoicePendingAction } from './voice.helpers';

function withSpokenText(
  result: VoiceInterpretResult,
  locale: 'bn' | 'en'
): VoiceInterpretResult {
  const baseSpoken =
    result.spokenText ?? formatTextForHumanSpeech(result.replyText, locale);
  const confirmSuffix = result.pendingAction
    ? locale === 'bn'
      ? ' হ্যাঁ বললে লিখে রাখবো, আর না বললে বাতিল করবো।'
      : ' Say yes to confirm and save, or say no to cancel.'
    : '';
  return {
    ...result,
    spokenText: `${baseSpoken}${confirmSuffix}`.trim(),
  };
}

async function ensureVoiceEnabled(shopId: string): Promise<string> {
  const shop = await prisma.shop.findFirst({
    where: { id: shopId, deletedAt: null },
    select: {
      name: true,
      settings: { select: { voiceAssistantEnabled: true } },
    },
  });
  if (!shop) {
    throw AppError.notFound('দোকানের তথ্য পাওয়া যায়নি');
  }
  if (shop.settings && shop.settings.voiceAssistantEnabled === false) {
    throw AppError.forbidden('সেটিংস থেকে ভয়েস অ্যাসিস্ট্যান্ট বন্ধ করা আছে');
  }
  return shop.name;
}

export const voiceService = {
  async getCapabilities(shopId: string) {
    const shop = await prisma.shop.findFirst({
      where: { id: shopId, deletedAt: null },
      select: {
        settings: { select: { voiceAssistantEnabled: true } },
      },
    });
    if (!shop) {
      throw AppError.notFound('দোকানের তথ্য পাওয়া যায়নি');
    }

    return {
      voiceAssistantEnabled: shop.settings?.voiceAssistantEnabled ?? true,
      aiSpeechEnabled: Boolean(env.GEMINI_API_KEY),
      neuralVoiceEnabled: Boolean(
        env.GEMINI_API_KEY || env.AZURE_SPEECH_KEY || env.GOOGLE_TTS_API_KEY
      ),
      model: env.GEMINI_VOICE_MODEL,
      supportedIntents: VOICE_INTENTS.filter((i) => i !== 'unknown'),
    };
  },

  async speakReply(shopId: string, input: SpeakVoiceInput) {
    await ensureVoiceEnabled(shopId);
    const tts = await synthesizeSpeechWithGemini(input.text, input.locale);
    return {
      audioBase64: tts.audioBase64,
      mimeType: tts.mimeType,
      spokenText: tts.spokenText,
      model: tts.model,
      quotaExhausted: Boolean(tts.quotaExhausted),
    };
  },

  async interpretCommand(
    shopId: string,
    actorUserId: string,
    actorRole: UserRole,
    input: InterpretVoiceInput
  ): Promise<VoiceInterpretResult> {
    const result = await voiceService.resolveVoiceCommand(
      shopId,
      actorUserId,
      actorRole,
      input
    );
    return withSpokenText(result, input.locale);
  },

  async resolveVoiceCommand(
    shopId: string,
    _actorUserId: string,
    actorRole: UserRole,
    input: InterpretVoiceInput
  ): Promise<VoiceInterpretResult> {
    const shopName = await ensureVoiceEnabled(shopId);
    const locale = input.locale;
    const isBn = locale === 'bn';

    const [categories, customersRes, suppliersRes, productsRes] =
      await Promise.all([
        expensesService.listCategories(shopId),
        partiesService.listCustomers(shopId, 1, 100),
        partiesService.listSuppliers(shopId, 1, 100),
        productsService.listProducts(shopId, {
          page: 1,
          limit: 100,
          search: undefined,
          status: 'active',
          stockFilter: 'all',
          sort: 'name_asc',
        }),
      ]);

    const customers = customersRes.items;
    const suppliers = suppliersRes.items;
    const products = productsRes.items;
    const shopData: ShopVoicePreloadedData = {
      shopName,
      categories,
      customers,
      suppliers,
    };

    let source: 'gemini' | 'rule' = 'rule';
    let parsed: ParsedVoiceIntent | null = null;

    if (env.GEMINI_API_KEY) {
      const executeTool = createVoiceToolExecutor({
        shopId,
        actorRole,
        locale,
        shopData,
      });

      const outcome = await interpretWithGemini({
        text: input.text,
        audioBase64: input.audioBase64,
        mimeType: input.mimeType,
        locale,
        recentTurns: input.recentTurns,
        context: {
          shopName,
          categories: categories.map((c) => c.name),
          customers: customers.map((c) => c.name),
          suppliers: suppliers.map((s) => `${s.companyName} (${s.name})`),
          products: products.map((p) => p.name),
        },
        executeTool,
      });

      if (outcome?.kind === 'answer') {
        return outcome.result;
      }
      if (outcome?.kind === 'parsed') {
        parsed = outcome.parsed;
        source = 'gemini';
      }
    }

    if (!parsed) {
      if (input.audioBase64 && !input.text) {
        return {
          intent: 'unknown',
          recognizedText: isBn ? '(অডিও কমান্ড)' : '(Audio command)',
          replyText: isBn
            ? 'কথাটি পরিষ্কার বোঝা যায়নি — দয়া করে মাইকের কাছে স্পষ্ট করে বলুন অথবা নিচের ঘরে লিখুন।'
            : 'Could not hear clearly right now — please speak clearly or type below.',
          source: 'rule',
          pendingAction: null,
        };
      }
      parsed = parseVoiceCommandDeterministic(input.text ?? '', locale);
    }

    const recognizedText = parsed.recognizedText;

    switch (parsed.intent) {
      case 'today_summary':
      case 'period_report': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        if (parsed.startDate || parsed.endDate) {
          const metrics = await reportsService.getPeriodMetrics(shopId, {
            startDate: parsed.startDate,
            endDate: parsed.endDate,
          });
          const rangeText = `${formatDhakaDate(metrics.range.startDate, locale)} - ${formatDhakaDate(metrics.range.endDate, locale)}`;
          return {
            intent: 'period_report',
            recognizedText,
            replyText: isBn
              ? `${rangeText} সময়ে ${toBnDigits(metrics.salesCount)} টি চালানে মোট বিক্রি ${formatPaisa(metrics.totalSalesPaisa, 'bn')}, খরচ ${formatPaisa(metrics.totalExpensesPaisa, 'bn')} এবং নিট লাভ ${formatPaisa(metrics.netProfitPaisa, 'bn')}।`
              : `From ${rangeText} across ${metrics.salesCount} invoices: total sales ${formatPaisa(metrics.totalSalesPaisa, 'en')}, expenses ${formatPaisa(metrics.totalExpensesPaisa, 'en')}, and net profit ${formatPaisa(metrics.netProfitPaisa, 'en')}.`,
            source,
            pendingAction: null,
          };
        }

        const preset =
          parsed.intent === 'today_summary' ? 'today' : parsed.preset;
        const summary = await reportsService.getDashboardSummary(
          shopId,
          preset
        );
        const periodLabel = PRESET_LABELS[preset][locale];
        const replyText = isBn
          ? `${periodLabel} ${toBnDigits(summary.periodSalesCount)} টি চালানে মোট বিক্রি ${formatPaisa(summary.periodSalesPaisa, 'bn')} এবং নিট লাভ ${formatPaisa(summary.periodNetProfitPaisa, 'bn')}। হাতে ও অ্যাকাউন্টে মোট ক্যাশ রয়েছে ${formatPaisa(summary.totalCashPaisa, 'bn')}।`
          : `${periodLabel} across ${summary.periodSalesCount} invoices: total sales ${formatPaisa(summary.periodSalesPaisa, 'en')}, net profit ${formatPaisa(summary.periodNetProfitPaisa, 'en')}. Total cash balance: ${formatPaisa(summary.totalCashPaisa, 'en')}.`;

        return {
          intent: parsed.intent,
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'top_selling_products':
      case 'least_selling_products': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        const isLeast = parsed.intent === 'least_selling_products';
        const preset = parsed.preset ?? (isLeast ? 'month' : 'all');
        const periodLabel =
          parsed.startDate || parsed.endDate
            ? `${parsed.startDate ?? ''} - ${parsed.endDate ?? ''}`
            : PRESET_LABELS[preset][locale];

        const ranking = await reportsService.getProductSalesRanking(shopId, {
          order: isLeast ? 'bottom' : 'top',
          sortBy: parsed.query?.toLowerCase().includes('revenue')
            ? 'revenue'
            : 'quantity',
          preset,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          includeZeroSales: isLeast,
          limit: 5,
        });

        if (ranking.items.length === 0) {
          return {
            intent: parsed.intent,
            recognizedText,
            replyText: isBn
              ? `${periodLabel} কোনো পণ্য বিক্রির হিসাব পাওয়া যায়নি।`
              : `${periodLabel}, no product sales were found.`,
            source,
            pendingAction: null,
          };
        }

        const topList = ranking.items
          .slice(0, 3)
          .map(
            (item, idx) =>
              `${isBn ? toBnDigits(idx + 1) : idx + 1}. ${item.productName} (${formatQty(item.soldBaseQty, item.baseUnit, locale)}, ${formatPaisa(item.revenuePaisa, locale)})`
          )
          .join('; ');
        const leader = ranking.items[0]!;

        const replyText = isLeast
          ? isBn
            ? `${periodLabel} সবচেয়ে কম বিক্রি হওয়া পণ্য: ${topList}। (মোট ${toBnDigits(ranking.unsoldProductCount)} টি সক্রিয় পণ্য এই সময়ে বিক্রি হয়নি)।`
            : `${periodLabel}, the least-selling products are: ${topList} (${ranking.unsoldProductCount} active products had zero sales).`
          : isBn
            ? `${periodLabel} সবচেয়ে বেশি বিক্রি হয়েছে "${leader.productName}" — মোট ${formatQty(leader.soldBaseQty, leader.baseUnit, 'bn')}, বিক্রি ${formatPaisa(leader.revenuePaisa, 'bn')} এবং লাভ ${formatPaisa(leader.profitPaisa, 'bn')}। শীর্ষ তালিকা: ${topList}।`
            : `${periodLabel}, the top-selling product is "${leader.productName}" with ${formatQty(leader.soldBaseQty, leader.baseUnit, 'en')} sold, revenue ${formatPaisa(leader.revenuePaisa, 'en')}, and profit ${formatPaisa(leader.profitPaisa, 'en')}. Top items: ${topList}.`;

        return {
          intent: parsed.intent,
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'period_comparison': {
        requireIntentPermission(actorRole, 'reports.view', locale);
        const dhaka = getDhakaDateContext();
        const cmp = await reportsService.comparePeriods(
          shopId,
          { startDate: dhaka.previousMonthStart, endDate: dhaka.previousMonthEnd },
          { startDate: dhaka.currentMonthStart, endDate: dhaka.today }
        );
        const pctStr =
          cmp.delta.salesChangePercent === null
            ? ''
            : isBn
              ? ` (${toBnDigits(cmp.delta.salesChangePercent)}%)`
              : ` (${cmp.delta.salesChangePercent}%)`;
        const replyText = isBn
          ? `গত মাসে মোট বিক্রি ছিল ${formatPaisa(cmp.periodA.totalSalesPaisa, 'bn')} এবং এই মাসে এখন পর্যন্ত বিক্রি ${formatPaisa(cmp.periodB.totalSalesPaisa, 'bn')} — পার্থক্য ${formatPaisa(cmp.delta.salesDeltaPaisa, 'bn')}${pctStr}।`
          : `Last month total sales were ${formatPaisa(cmp.periodA.totalSalesPaisa, 'en')} vs ${formatPaisa(cmp.periodB.totalSalesPaisa, 'en')} so far this month (change ${formatPaisa(cmp.delta.salesDeltaPaisa, 'en')}${pctStr}).`;

        return {
          intent: 'period_comparison',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'expense_summary': {
        requireIntentPermission(actorRole, 'expenses.manage', locale);
        const preset = parsed.preset ?? 'month';
        const periodLabel =
          parsed.startDate || parsed.endDate
            ? `${parsed.startDate ?? ''} - ${parsed.endDate ?? ''}`
            : PRESET_LABELS[preset][locale];

        const summary = await expensesService.getSummaryByRange(shopId, {
          preset,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          limit: 5,
        });

        if (summary.totalAmountPaisa <= 0) {
          return {
            intent: 'expense_summary',
            recognizedText,
            replyText: isBn
              ? `${periodLabel} কোনো খরচের এন্ট্রি পাওয়া যায়নি।`
              : `${periodLabel}, no expenses have been recorded.`,
            source,
            pendingAction: null,
          };
        }

        const topCategoriesText = summary.categories
          .slice(0, 3)
          .map((c) => `${c.categoryName} (${formatPaisa(c.totalAmountPaisa, locale)})`)
          .join(', ');
        const topCategory = summary.categories[0]!;

        const replyText = isBn
          ? `${periodLabel} ${toBnDigits(summary.expenseCount)} টি এন্ট্রিতে মোট খরচ ${formatPaisa(summary.totalAmountPaisa, 'bn')}। সর্বোচ্চ খরচ "${topCategory.categoryName}" খাতে (${formatPaisa(topCategory.totalAmountPaisa, 'bn')})। শীর্ষ খাত: ${topCategoriesText}।`
          : `${periodLabel}, total expenses are ${formatPaisa(summary.totalAmountPaisa, 'en')} across ${summary.expenseCount} entries. Highest category: "${topCategory.categoryName}" (${formatPaisa(topCategory.totalAmountPaisa, 'en')}). Top categories: ${topCategoriesText}.`;

        return {
          intent: 'expense_summary',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'cashbook_summary': {
        if (
          !hasPermission(actorRole, 'cashbook.manage') &&
          !hasPermission(actorRole, 'reports.view')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'ক্যাশবুক ও ব্যালেন্স দেখার অনুমতি নেই'
              : 'Not permitted to view cashbook balances'
          );
        }
        const summary = await cashbookService.getSummaryByRange(shopId, {
          preset: parsed.preset ?? 'today',
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          limit: 5,
        });
        const nonZeroAccounts = summary.accounts
          .filter((a) => a.balancePaisa !== 0)
          .map(
            (a) =>
              `${METHOD_LABELS[a.method][locale]}: ${formatPaisa(a.balancePaisa, locale)}`
          )
          .join(', ');

        const replyText = isBn
          ? `দোকানের মোট ক্যাশ ও অ্যাকাউন্ট ব্যালেন্স ${formatPaisa(summary.totalCashPaisa, 'bn')}${nonZeroAccounts ? ` (${nonZeroAccounts})` : ''}।`
          : `Total cash and accounts balance is ${formatPaisa(summary.totalCashPaisa, 'en')}${nonZeroAccounts ? ` (${nonZeroAccounts})` : ''}.`;

        return {
          intent: 'cashbook_summary',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'expiry_alert': {
        if (
          !hasPermission(actorRole, 'products.manage') &&
          !hasPermission(actorRole, 'sales.create')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'মেয়াদ সংক্রান্ত স্টক তথ্য দেখার অনুমতি নেই'
              : 'Not permitted to view product expiry information'
          );
        }
        const overview = await inventoryService.getSummary(shopId);
        const soonCutoffKey = format(addDays(new Date(), 45), 'yyyy-MM-dd');
        const trackedWithExpiry = overview.items
          .filter(
            (item): item is typeof item & { nearestExpiryDate: string } =>
              item.trackExpiry && item.nearestExpiryDate !== null
          )
          .sort((a, b) =>
            a.nearestExpiryDate.localeCompare(b.nearestExpiryDate)
          );
        const expiringSoon = trackedWithExpiry.filter(
          (item) => item.nearestExpiryDate.slice(0, 10) <= soonCutoffKey
        );

        const targetList =
          expiringSoon.length > 0 ? expiringSoon : trackedWithExpiry;
        if (targetList.length === 0) {
          return {
            intent: 'expiry_alert',
            recognizedText,
            replyText: isBn
              ? 'এই মুহূর্তে মেয়াদোত্তীর্ণ বা মেয়াদ শেষ হতে যাওয়া কোনো পণ্য পাওয়া যায়নি।'
              : 'No products with tracked expiry dates are expiring soon.',
            source,
            pendingAction: null,
          };
        }

        const topText = targetList
          .slice(0, 3)
          .map(
            (item) =>
              `${item.name} (${formatDhakaDate(item.nearestExpiryDate, locale)})`
          )
          .join(', ');

        const replyText =
          expiringSoon.length > 0
            ? isBn
              ? `আগামী ৪৫ দিনের মধ্যে ${toBnDigits(overview.valuation.expiringSoonCount)} টি পণ্যের মেয়াদ শেষ হতে পারে বা ইতোমধ্যে শেষ হয়েছে: ${topText}।`
              : `${overview.valuation.expiringSoonCount} products are expired or expiring within 45 days: ${topText}.`
            : isBn
              ? `আগামী ৪৫ দিনের মধ্যে মেয়াদ শেষ হওয়ার ঝুঁকিতে কোনো পণ্য নেই। নিকটতম মেয়াদ: ${topText}।`
              : `No products are expiring within 45 days. Nearest expiry dates: ${topText}.`;

        return {
          intent: 'expiry_alert',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'low_stock': {
        if (
          !hasPermission(actorRole, 'products.manage') &&
          !hasPermission(actorRole, 'sales.create')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'স্টক তথ্য দেখার অনুমতি নেই'
              : 'Not permitted to view stock information'
          );
        }
        const overview = await inventoryService.getSummary(shopId);
        const lowItems = overview.items.filter(
          (item) => item.currentStock <= item.minStock
        );
        const topNames = lowItems
          .slice(0, 3)
          .map(
            (item) =>
              `${item.name} (${formatQty(item.currentStock, item.baseUnit, locale)})`
          )
          .join(', ');

        const replyText =
          lowItems.length === 0
            ? isBn
              ? 'এই মুহূর্তে কোনো পণ্যের স্টক কম বা শেষ নেই।'
              : 'No products are currently low or out of stock.'
            : isBn
              ? `মোট ${toBnDigits(overview.valuation.lowStockCount)} টি পণ্য কম স্টকে এবং ${toBnDigits(overview.valuation.outOfStockCount)} টি স্টক শেষে আছে। জরুরি পণ্য: ${topNames}।`
              : `${overview.valuation.lowStockCount} products are low stock and ${overview.valuation.outOfStockCount} are out of stock. Priority items: ${topNames}.`;

        return {
          intent: 'low_stock',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'customer_due': {
        requireIntentPermission(actorRole, 'parties.manage', locale);
        if (parsed.query) {
          const best = customers
            .map((c) => ({
              c,
              score: Math.max(
                scoreNameMatch(parsed.query!, c.name),
                scoreNameMatch(parsed.query!, c.phone)
              ),
            }))
            .sort((a, b) => b.score - a.score)[0];

          if (best && best.score >= 50) {
            const replyText =
              best.c.currentDuePaisa > 0
                ? isBn
                  ? `কাস্টমার "${best.c.name}"-এর কাছে বর্তমান বাকি ${formatPaisa(best.c.currentDuePaisa, 'bn')} (মোট ক্রয় ${formatPaisa(best.c.totalPurchasePaisa, 'bn')})।`
                  : `Customer "${best.c.name}" currently owes ${formatPaisa(best.c.currentDuePaisa, 'en')}.`
                : isBn
                  ? `কাস্টমার "${best.c.name}"-এর কাছে কোনো বাকি পাওনা নেই (০ টাকা)।`
                  : `Customer "${best.c.name}" has zero pending due.`;

            return {
              intent: 'customer_due',
              recognizedText,
              replyText,
              source,
              pendingAction: null,
            };
          }
        }

        const dueCustomers = customers
          .filter((c) => c.currentDuePaisa > 0)
          .sort((a, b) => b.currentDuePaisa - a.currentDuePaisa);
        const totalDue = dueCustomers.reduce(
          (sum, c) => sum + c.currentDuePaisa,
          0
        );
        const topText = dueCustomers
          .slice(0, 3)
          .map(
            (c) => `${c.name} (${formatPaisa(c.currentDuePaisa, locale)})`
          )
          .join(', ');

        const replyText =
          dueCustomers.length === 0
            ? isBn
              ? 'কোনো কাস্টমারের কাছে বর্তমানে বাকি পাওনা নেই।'
              : 'No customers currently have pending due.'
            : isBn
              ? `${toBnDigits(dueCustomers.length)} জন কাস্টমারের কাছে মোট ${formatPaisa(totalDue, 'bn')} বাকি পাওনা রয়েছে। শীর্ষ বাকি: ${topText}।`
              : `${dueCustomers.length} customers owe a total of ${formatPaisa(totalDue, 'en')}. Top dues: ${topText}.`;

        return {
          intent: 'customer_due',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'supplier_payable': {
        requireIntentPermission(actorRole, 'parties.manage', locale);
        if (parsed.query) {
          const best = suppliers
            .map((s) => ({
              s,
              score: Math.max(
                scoreNameMatch(parsed.query!, s.companyName),
                scoreNameMatch(parsed.query!, s.name)
              ),
            }))
            .sort((a, b) => b.score - a.score)[0];

          if (best && best.score >= 50) {
            const replyText =
              best.s.currentPayablePaisa > 0
                ? isBn
                  ? `সাপ্লায়ার "${best.s.companyName}"-এর পাওনা দেনা ${formatPaisa(best.s.currentPayablePaisa, 'bn')}।`
                  : `Payable to "${best.s.companyName}" is ${formatPaisa(best.s.currentPayablePaisa, 'en')}.`
                : isBn
                  ? `সাপ্লায়ার "${best.s.companyName}"-এর কাছে কোনো দেনা নেই।`
                  : `No pending payable to "${best.s.companyName}".`;

            return {
              intent: 'supplier_payable',
              recognizedText,
              replyText,
              source,
              pendingAction: null,
            };
          }
        }

        const payableSuppliers = suppliers
          .filter((s) => s.currentPayablePaisa > 0)
          .sort((a, b) => b.currentPayablePaisa - a.currentPayablePaisa);
        const totalPayable = payableSuppliers.reduce(
          (sum, s) => sum + s.currentPayablePaisa,
          0
        );
        const topText = payableSuppliers
          .slice(0, 3)
          .map(
            (s) =>
              `${s.companyName} (${formatPaisa(s.currentPayablePaisa, locale)})`
          )
          .join(', ');

        const replyText =
          payableSuppliers.length === 0
            ? isBn
              ? 'কোনো সাপ্লায়ারের কাছে বর্তমানে দেনা বাকি নেই।'
              : 'No pending supplier payables.'
            : isBn
              ? `${toBnDigits(payableSuppliers.length)} জন সাপ্লায়ারের কাছে মোট দেনা ${formatPaisa(totalPayable, 'bn')}। শীর্ষ দেনা: ${topText}।`
              : `${payableSuppliers.length} suppliers have total payable ${formatPaisa(totalPayable, 'en')}. Top: ${topText}.`;

        return {
          intent: 'supplier_payable',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'product_check': {
        if (
          !hasPermission(actorRole, 'products.manage') &&
          !hasPermission(actorRole, 'sales.create')
        ) {
          throw AppError.forbidden(
            isBn
              ? 'পণ্যের তথ্য দেখার অনুমতি নেই'
              : 'Not permitted to inspect products'
          );
        }

        const term = parsed.query ?? '';
        const matched =
          term.length >= 2
            ? products
                .map((p) => ({
                  p,
                  score: Math.max(
                    scoreNameMatch(term, p.name),
                    scoreNameMatch(term, p.sku)
                  ),
                }))
                .filter((x) => x.score >= 40)
                .sort((a, b) => b.score - a.score)[0]?.p
            : undefined;

        if (!matched) {
          return {
            intent: 'unknown',
            recognizedText,
            replyText: isBn
              ? `"${term || recognizedText}" নামে কোনো পণ্য খুঁজে পাওয়া যায়নি। দয়া করে সঠিক পণ্যের নাম বলুন।`
              : `No matching product found for "${term || recognizedText}".`,
            source,
            pendingAction: null,
          };
        }

        const replyText = isBn
          ? `"${matched.name}" এর বর্তমান স্টক ${formatQty(matched.currentStock, matched.baseUnit, 'bn')} এবং খুচরা বিক্রয়মূল্য প্রতি ${matched.baseUnit} ${formatPaisa(matched.sellingPricePaisa, 'bn')}।`
          : `"${matched.name}" has ${formatQty(matched.currentStock, matched.baseUnit, 'en')} in stock at ${formatPaisa(matched.sellingPricePaisa, 'en')} per ${matched.baseUnit}.`;

        return {
          intent: 'product_check',
          recognizedText,
          replyText,
          source,
          pendingAction: null,
        };
      }

      case 'create_expense':
      case 'collect_due':
      case 'add_customer_due':
      case 'pay_supplier':
        return buildPendingProposal({
          kind: parsed.intent,
          actorRole,
          locale,
          amountPaisa: parsed.amountPaisa,
          paymentMethod: parsed.paymentMethod,
          partyQuery: parsed.query,
          title: parsed.title,
          categoryHint: parsed.categoryHint,
          recognizedText,
          source,
          shopData,
        });

      case 'recent_transactions':
      case 'general_analytics':
      case 'unknown':
      default:
        return {
          intent: 'unknown',
          recognizedText,
          replyText: isBn
            ? 'আপনার কথা বুঝতে পেরেছি, তবে সঠিক তথ্য পেতে "আজকের বিক্রি", "সবচেয়ে বেশি বা কম বিক্রি হওয়া পণ্য", "কোন খাতে খরচ বেশি", "কম স্টক", "বাকি পাওনা", অথবা "খরচ ২৫০ টাকা লিখ" বলুন।'
            : 'Please ask about "today\'s sales", "top or least selling products", "expense summary", "low stock", "customer due", or "record expense 250 taka".',
          source,
          pendingAction: null,
        };
    }
  },

  async executeAction(
    shopId: string,
    actorUserId: string,
    actorRole: UserRole,
    input: ExecuteVoiceInput,
    ipAddress?: string
  ) {
    await ensureVoiceEnabled(shopId);

    switch (input.kind) {
      case 'create_expense': {
        requireIntentPermission(actorRole, 'expenses.manage', 'bn');
        const created = await expensesService.createExpense(
          shopId,
          actorUserId,
          {
            categoryId: input.categoryId,
            title: input.title,
            amountPaisa: input.amountPaisa,
            paymentMethod: input.paymentMethod,
            note: input.note ?? 'ভয়েস অ্যাসিস্ট্যান্ট থেকে সংরক্ষিত',
          },
          ipAddress
        );
        await recordAuditLog(prisma, {
          shopId,
          actorUserId,
          action: 'VOICE_ACTION_EXECUTED',
          entityType: 'expense',
          entityId: created.id,
          metadata: { kind: input.kind, amountPaisa: input.amountPaisa },
          ipAddress,
        });
        return { executed: true, kind: input.kind, entityId: created.id };
      }

      case 'collect_due':
      case 'add_customer_due': {
        requireIntentPermission(actorRole, 'parties.manage', 'bn');
        const result = await partiesService.addCustomerKhataEntry(
          shopId,
          actorUserId,
          input.customerId,
          input.kind === 'collect_due'
            ? {
                mode: 'collection',
                amountPaisa: input.amountPaisa,
                method: input.method,
                note: input.note ?? 'ভয়েস অ্যাসিস্ট্যান্ট থেকে বাকি আদায়',
              }
            : {
                mode: 'due',
                amountPaisa: input.amountPaisa,
                method: 'cash',
                note: input.note ?? 'ভয়েস অ্যাসিস্ট্যান্ট থেকে খাতা বাকি',
              },
          ipAddress
        );
        const entityId =
          'payment' in result ? result.payment.id : result.id;
        await recordAuditLog(prisma, {
          shopId,
          actorUserId,
          action: 'VOICE_ACTION_EXECUTED',
          entityType: 'customer_khata',
          entityId,
          metadata: { kind: input.kind, amountPaisa: input.amountPaisa },
          ipAddress,
        });
        return { executed: true, kind: input.kind, entityId };
      }

      case 'pay_supplier': {
        requireIntentPermission(actorRole, 'parties.manage', 'bn');
        const result = await partiesService.paySupplier(
          shopId,
          actorUserId,
          input.supplierId,
          {
            amountPaisa: input.amountPaisa,
            method: input.method,
            note: input.note ?? 'ভয়েস অ্যাসিস্ট্যান্ট থেকে সাপ্লায়ার পরিশোধ',
          },
          ipAddress
        );
        await recordAuditLog(prisma, {
          shopId,
          actorUserId,
          action: 'VOICE_ACTION_EXECUTED',
          entityType: 'supplier_payment',
          entityId: result.payment.id,
          metadata: { kind: input.kind, amountPaisa: input.amountPaisa },
          ipAddress,
        });
        return { executed: true, kind: input.kind, entityId: result.payment.id };
      }
    }
  },
};
