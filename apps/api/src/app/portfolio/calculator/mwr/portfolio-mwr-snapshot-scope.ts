import {
  isPendingSecuritiesTrade,
  isReversedSecuritiesSettlement
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';
import type {
  CashClassificationInput,
  ClassificationCashEvent,
  ClassificationOrder
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';

function isCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const timestamp = Date.parse(`${value}T00:00:00.000Z`);

  return (
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === value
  );
}

/**
 * Reconstructs the classification reader's interval scope
 * from a wider coherent acquisition.
 *
 * Related orders, settlements and transfer counterparts
 * must remain available outside the requested interval.
 *
 * The source acquisition is never mutated.
 */
export function scopeMwrClassificationInput(
  input: CashClassificationInput,
  startDate: string,
  endDate: string
): CashClassificationInput {
  if (
    !isCivilDate(startDate) ||
    !isCivilDate(endDate) ||
    startDate > endDate ||
    startDate < input.startDate ||
    endDate > input.endDate
  ) {
    throw new RangeError('Invalid classification snapshot interval');
  }

  const inRange = (date: string) => date >= startDate && date <= endDate;

  const sourceOrders = new Map(input.orders.map((order) => [order.id, order]));

  const sourceEvents = new Map(input.events.map((event) => [event.id, event]));

  if (
    sourceOrders.size !== input.orders.length ||
    sourceEvents.size !== input.events.length
  ) {
    throw new TypeError('Duplicate classification snapshot identifiers');
  }

  const orders = new Map<string, ClassificationOrder>();
  const events = new Map<string, ClassificationCashEvent>();

  const accounts = new Map(
    input.accounts.map((account) => [account.id, account])
  );

  // Retain pending trades as well as orders in range.
  for (const order of input.orders) {
    const settlement = order.cashEventId
      ? sourceEvents.get(order.cashEventId)
      : undefined;
    if (
      inRange(order.date) ||
      isReversedSecuritiesSettlement(
        order,
        accounts.get(order.accountId ?? '')?.cashState?.openingDate,
        settlement?.date,
        startDate,
        endDate
      ) ||
      (order.date < startDate &&
        isPendingSecuritiesTrade(
          order,
          accounts.get(order.accountId ?? '')?.cashState?.openingDate,
          settlement?.date,
          startDate
        ))
    ) {
      orders.set(order.id, order);
    }
  }

  for (const event of input.events) {
    if (inRange(event.date)) {
      events.set(event.id, event);
    }
  }

  // Original reader: orders linked to in-range events.
  for (const event of events.values()) {
    if (event.orderId !== null) {
      const order = sourceOrders.get(event.orderId);

      if (order) {
        orders.set(order.id, order);
      }
    }
  }

  // Original reader: settlements linked to selected orders.
  for (const event of input.events) {
    if (event.orderId !== null && orders.has(event.orderId)) {
      events.set(event.id, event);
    }
  }

  // Original reader: all persisted transfer counterparts.
  const transferIds = new Set(
    [...events.values()]
      .map(({ transferId }) => transferId)
      .filter((id): id is string => id !== null)
  );

  for (const event of input.events) {
    if (event.transferId !== null && transferIds.has(event.transferId)) {
      events.set(event.id, event);
    }
  }

  return {
    ...input,
    startDate,
    endDate,
    orders: [...orders.values()],
    events: [...events.values()]
  };
}
