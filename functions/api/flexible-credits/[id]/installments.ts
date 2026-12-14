import type { AppPagesFunction } from '../../../lib/types';
import {
  handleFlexibleCreditInstallmentCancel,
  handleFlexibleCreditInstallmentPost,
} from '../installments';

/**
 * POST /api/flexible-credits/:id/installments
 * Meneruskan pembayaran angsuran ke-n atau pembatalan (`action='cancel_installment'`) dengan `params.id` terpasang.
 */
export const onRequestPost: AppPagesFunction = (context) => {
  const routeId = typeof context.params?.id === 'string' ? context.params.id.trim() : '';
  return handleFlexibleCreditInstallmentPost(context, routeId || undefined);
};

/**
 * DELETE /api/flexible-credits/:id/installments
 * Meneruskan pembatalan angsuran dengan `params.id` terpasang.
 */
export const onRequestDelete: AppPagesFunction = (context) => {
  const routeId = typeof context.params?.id === 'string' ? context.params.id.trim() : '';
  return handleFlexibleCreditInstallmentCancel(context, routeId || undefined);
};
