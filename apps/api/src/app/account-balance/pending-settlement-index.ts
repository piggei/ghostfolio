import { Big } from 'big.js';

import type {
  CashClassificationInput,
  NativeAmount
} from './cash-event-classifier';
import { matchesSettledAmount } from './cash-settlement-amount';

export interface VerifiedPendingSettlement extends NativeAmount {
  orderId: string;
  accountId: string;
  tradeDate: string;
  settlementDate: string;
}

function date(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new TypeError('Invalid civil date');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new TypeError('Invalid civil date');
  }
  return value;
}

function unique<T extends { id: string }>(
  records: readonly T[]
): Map<string, T> {
  const result = new Map(records.map((record) => [record.id, record]));
  if (result.size !== records.length)
    throw new TypeError('Duplicate source identifiers');
  return result;
}

/** Candidate extraction only. Never overrides cash classification or coverage. */
export function buildPendingSettlementIndex(input: CashClassificationInput) {
  const start = date(input.startDate);
  const end = date(input.endDate);
  if (start > end) throw new RangeError('Reversed settlement range');
  const accounts = unique(input.accounts);
  unique(input.orders);
  const events = unique(input.events);
  const scoped = input.accountIds ? new Set(input.accountIds) : undefined;
  if (
    input.accounts.some((account) => account.userId !== input.userId) ||
    input.orders.some(
      (order) =>
        order.userId !== input.userId ||
        (order.accountId !== null && !accounts.has(order.accountId))
    ) ||
    input.events.some(
      (event) => event.userId !== input.userId || !accounts.has(event.accountId)
    ) ||
    input.accountIds?.some((id) => !accounts.has(id))
  ) {
    throw new TypeError('Invalid settlement ownership or scope');
  }
  const eventCounts = new Map<string, number>();
  const orderCounts = new Map<string, number>();
  for (const event of input.events) {
    date(event.date);
    if (event.orderId !== null)
      eventCounts.set(event.orderId, (eventCounts.get(event.orderId) ?? 0) + 1);
  }
  for (const order of input.orders) {
    date(order.date);
    if (order.cashEventId !== null)
      orderCounts.set(
        order.cashEventId,
        (orderCounts.get(order.cashEventId) ?? 0) + 1
      );
  }
  const verified: VerifiedPendingSettlement[] = [];
  const rejectedOrderIds: string[] = [];
  for (const order of input.orders) {
    if (!order.accountId || (order.type !== 'BUY' && order.type !== 'SELL'))
      continue;
    const account = accounts.get(order.accountId);
    const state = account?.cashState;
    if (
      !account ||
      account.excluded ||
      (scoped && !scoped.has(account.id)) ||
      !state ||
      order.date < date(state.openingDate)
    )
      continue;
    const event = order.cashEventId ? events.get(order.cashEventId) : undefined;
    // Do not discard a future trade whose reversed cash leg already affects NAV.
    if (order.date > end && (!event || event.date > end)) continue;
    // Same-day settlements remain the responsibility of the existing classifier.
    if (event?.date === order.date) continue;
    if (event && event.date < start && event.date > order.date) continue;
    // Deferred FX conversions require evidence not supplied by this index.
    const currency = order.currency ?? order.symbolCurrency;
    if (!currency || currency !== order.symbolCurrency) {
      rejectedOrderIds.push(order.id);
      continue;
    }
    try {
      if (
        !event ||
        event.date <= order.date ||
        !state.includeCashInPortfolio ||
        order.accountUserId !== input.userId ||
        event.accountId !== account.id ||
        event.orderId !== order.id ||
        eventCounts.get(order.id) !== 1 ||
        orderCounts.get(event.id) !== 1 ||
        event.type !== 'MOVEMENT' ||
        event.economicClassification !== null ||
        event.transferId !== null ||
        [
          event.transferCounterpartyAccountId,
          event.transferCounterpartyMode,
          event.transferCounterpartyAmount,
          event.transferCounterpartyCurrency
        ].some((value) => value !== null) ||
        !Number.isSafeInteger(event.sequence) ||
        event.sequence < 0 ||
        !currency ||
        currency !== state.currency ||
        currency !== account.currency ||
        !new Big(event.fee).eq(0)
      )
        throw new Error('Unverified relationship');
      const [quantity, unitPrice, fee, tax] = [
        order.quantity,
        order.unitPrice,
        order.fee,
        order.tax
      ].map((value) => new Big(value));
      if ([quantity, unitPrice, fee, tax].some((value) => value.lt(0)))
        throw new Error('Invalid trade amount');
      const expected = quantity
        .mul(unitPrice)
        .mul(order.type === 'BUY' ? -1 : 1)
        .minus(fee)
        .minus(tax);
      if (!matchesSettledAmount(expected.toFixed(), event.value, currency))
        throw new Error('Settlement amount mismatch');
      // Preserve the actual booked amount so the payable extinguishes exactly.
      verified.push({
        orderId: order.id,
        accountId: account.id,
        currency,
        amount: new Big(event.value).toFixed(),
        tradeDate: order.date,
        settlementDate: event.date
      });
    } catch {
      rejectedOrderIds.push(order.id);
    }
  }
  const changes = new Map<string, Map<string, Big>>();
  const add = (day: string, currency: string, amount: Big) => {
    const values = changes.get(day) ?? new Map<string, Big>();
    values.set(currency, (values.get(currency) ?? new Big(0)).plus(amount));
    changes.set(day, values);
  };
  for (const entry of verified) {
    const amount = new Big(entry.amount);
    add(
      entry.tradeDate < start ? start : entry.tradeDate,
      entry.currency,
      amount
    );
    if (entry.settlementDate <= end)
      add(entry.settlementDate, entry.currency, amount.neg());
  }
  const totals = new Map<string, Big>();
  const byDate = new Map<string, NativeAmount[]>();
  for (
    const day = new Date(`${start}T00:00:00Z`);
    day.toISOString().slice(0, 10) <= end;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const key = day.toISOString().slice(0, 10);
    for (const [currency, delta] of changes.get(key) ?? []) {
      const total = (totals.get(currency) ?? new Big(0)).plus(delta);
      if (total.eq(0)) totals.delete(currency);
      else totals.set(currency, total);
    }
    byDate.set(
      key,
      [...totals]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, amount]) => ({ currency, amount: amount.toFixed() }))
    );
    if (key === end) break;
  }
  return {
    verified: verified.sort((a, b) => a.orderId.localeCompare(b.orderId)),
    rejectedOrderIds: rejectedOrderIds.sort(),
    byDate
  };
}
