import type {
  CashClassificationItem,
  ClassificationOrder
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';
import type { VerifiedPendingSettlement } from '@ghostfolio/api/app/account-balance/pending-settlement-index';

export type MwrFxSettlementStatus =
  'VERIFIED' | 'CROSS_CURRENCY' | 'UNVERIFIED';

/**
 * Verifies the currency consistency of a classified
 * order and its persisted cash settlement.
 *
 * This does not infer missing FX conversions.
 */
export function verifyMwrFxSettlement({
  item,
  orders,
  deferredSettlement
}: {
  item: CashClassificationItem;
  orders: ReadonlyMap<string, ClassificationOrder>;
  deferredSettlement?: VerifiedPendingSettlement;
}): MwrFxSettlementStatus {
  if (
    item.classification !== 'complete' ||
    item.coverage !== 'verified' ||
    item.reconciliation !== 'none'
  ) {
    return 'UNVERIFIED';
  }

  if (item.sources.orderIds.length === 0) {
    return 'UNVERIFIED';
  }

  if (item.sources.orderIds.length !== 1) {
    return 'UNVERIFIED';
  }

  const order = orders.get(item.sources.orderIds[0]);
  const orderCurrency = order?.currency ?? order?.symbolCurrency;

  if (
    !order ||
    !orderCurrency ||
    !order.symbolCurrency ||
    !order.accountId ||
    !order.cashEventId ||
    (!deferredSettlement && order.date !== item.date) ||
    !item.sources.cashEventIds.includes(order.cashEventId) ||
    !item.sources.accountIds.includes(order.accountId)
  ) {
    return 'UNVERIFIED';
  }

  if (deferredSettlement) {
    const { orderId, accountId, currency, amount, tradeDate, settlementDate } =
      deferredSettlement;
    if (
      orderId !== order.id ||
      accountId !== order.accountId ||
      order.date !== tradeDate ||
      settlementDate <= tradeDate ||
      (order.type !== 'BUY' && order.type !== 'SELL') ||
      item.kind !== 'internal' ||
      item.sources.cashEventIds.length !== 1 ||
      item.sources.accountIds.length !== 1 ||
      item.externalFlows?.length !== 1 ||
      item.externalFlows[0].currency !== currency ||
      item.externalFlows[0].amount !== '0' ||
      orderCurrency !== currency ||
      order.symbolCurrency !== currency ||
      item.costs.some((cost) => cost.currency !== currency)
    ) {
      return 'UNVERIFIED';
    }
    if (item.date === tradeDate) {
      return item.cashChanges.length === 0 ? 'VERIFIED' : 'UNVERIFIED';
    }
    if (item.date === settlementDate) {
      const leg = item.cashChanges[0];
      return item.cashChanges.length === 1 &&
        leg.accountId === accountId &&
        leg.currency === currency &&
        leg.amount === amount &&
        item.costs.length === 0
        ? 'VERIFIED'
        : 'UNVERIFIED';
    }
    return 'UNVERIFIED';
  }

  const settlementLegs = item.cashChanges.filter(
    ({ accountId }) => accountId === order.accountId
  );

  if (settlementLegs.length !== 1 || item.cashChanges.length !== 1) {
    return 'UNVERIFIED';
  }

  const settlementCurrency = settlementLegs[0].currency;

  if (!settlementCurrency) {
    return 'UNVERIFIED';
  }

  if (
    orderCurrency !== settlementCurrency ||
    order.symbolCurrency !== settlementCurrency
  ) {
    return 'CROSS_CURRENCY';
  }

  if (item.costs.some(({ currency }) => currency !== settlementCurrency)) {
    return 'UNVERIFIED';
  }

  return 'VERIFIED';
}
