import type { PaymentStatus } from '@prisma/client';

export function calculateDueAmountPaisa(
  grandTotalPaisa: number,
  paidPaisa: number
): number {
  return Math.max(0, Math.round(grandTotalPaisa) - Math.round(paidPaisa));
}

export function derivePaymentStatus(
  grandTotalPaisa: number,
  paidPaisa: number
): PaymentStatus {
  const total = Math.max(0, Math.round(grandTotalPaisa));
  const paid = Math.max(0, Math.round(paidPaisa));
  if (total === 0 || paid >= total) {
    return 'paid';
  }
  if (paid > 0) {
    return 'partial';
  }
  return 'due';
}
