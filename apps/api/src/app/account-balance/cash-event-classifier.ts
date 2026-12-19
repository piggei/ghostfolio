import { CASH_MOVEMENT_CLASSIFICATIONS } from '@ghostfolio/common/interfaces';
import type { CashMovementClassification } from '@ghostfolio/common/interfaces';

import { Big } from 'big.js';

import { matchesSettledAmount } from './cash-settlement-amount';
import { buildPendingSettlementIndex } from './pending-settlement-index';
import type { VerifiedPendingSettlement } from './pending-settlement-index';

export { matchesSettledAmount } from './cash-settlement-amount';

/** Narrow database-reader contract. Decimal/Float fields are serialized as
 * decimal strings; Order.date is normalized to NG's accounting civil date.
 * excluded is resolved from the persisted Exclude from Analysis account tag.
 * Read every related order/transfer half, including excluded counterparties,
 * from the same transactional view. Do not supply synthetic cash activities.
 */
export interface ClassificationAccount {
  id: string;
  userId: string;
  currency: string | null;
  excluded: boolean;
  cashState: {
    currency: string;
    openingDate: string;
    openingBalance: string;
    revision: number;
    includeCashInPortfolio: boolean;
  } | null;
}

export interface ClassificationOrder {
  id: string;
  userId: string;
  accountId: string | null;
  accountUserId: string | null;
  date: string;
  currency: string | null;
  symbolCurrency: string;
  type: 'BUY' | 'SELL' | 'DIVIDEND' | 'INTEREST' | 'FEE' | 'LIABILITY';
  quantity: string;
  unitPrice: string;
  fee: string;
  tax: string;
  cashEventId: string | null;
}

export interface ClassificationCashEvent {
  id: string;
  userId: string;
  accountId: string;
  date: string;
  sequence: number;
  type: 'MOVEMENT' | 'CHECKPOINT';
  value: string;
  fee: string;
  economicClassification: CashMovementClassification | null;
  orderId: string | null;
  transferId: string | null;
  transferCounterpartyAccountId: string | null;
  transferCounterpartyMode: 'CASH' | 'LEGACY' | null;
  transferCounterpartyAmount: string | null;
  transferCounterpartyCurrency: string | null;
}

export interface CashClassificationInput {
  userId: string;
  startDate: string;
  endDate: string;
  /** Omit for the total portfolio. Only account-based scopes are supported. */
  accountIds?: readonly string[];
  accounts: readonly ClassificationAccount[];
  orders: readonly ClassificationOrder[];
  events: readonly ClassificationCashEvent[];
}

export interface NativeAmount {
  currency: string;
  amount: string;
}

export interface CashClassificationItem {
  date: string;
  kind:
    | 'opening'
    | 'manual'
    | 'internal'
    | 'income'
    | 'expense'
    | 'boundary'
    | 'transfer'
    | 'checkpoint'
    | 'unavailable';
  sources: {
    accountIds: string[];
    cashEventIds: string[];
    orderIds: string[];
    transferId: string | null;
    cashRevisions: { accountId: string; revision: number }[];
  };
  /** Diagnostic cash legs; never added to NAV by the classifier. */
  cashChanges: (NativeAmount & { accountId: string })[];
  /** Verified transfer principal, excluding explicit ledger fees. */
  transferPrincipal?: NativeAmount[];
  /** Native components, including explicit zeros; null means unknown. */
  externalFlows: NativeAmount[] | null;
  costs: {
    source: 'cashFee' | 'orderFee' | 'orderTax';
    currency: string;
    amount: string;
  }[];
  classification: 'complete' | 'unclassified';
  coverage: 'verified' | 'unavailable';
  reconciliation: 'none' | 'unresolved';
  issues: string[];
}

export interface DailyCashClassification {
  date: string;
  externalFlows: NativeAmount[] | null;
  classification: 'complete' | 'unclassified';
  coverage: 'verified' | 'unavailable';
  reconciliation: 'none' | 'unresolved';
  items: CashClassificationItem[];
}

/** Only managed securities trades can carry an unsettled position forward.
 * Orders predating ledger opening are not evidence of a missing settlement.
 */
export function isPendingSecuritiesTrade(
  order: Pick<ClassificationOrder, 'type' | 'date'>,
  openingDate: string | undefined,
  settlementDate: string | undefined,
  startDate: string
): boolean {
  return (
    (order.type === 'BUY' || order.type === 'SELL') &&
    openingDate !== undefined &&
    order.date >= openingDate &&
    (settlementDate === undefined || settlementDate >= startDate)
  );
}

/** Classifies persisted relationships only. No FX, ledger replay or inferred
 * manual causals. Available totals are native flows, not reporting-currency PnL.
 * An empty flow array is a certified zero; null is unavailable. Coverage must
 * also be verified before asserting complete classification to the PnL core.
 * Opening records are initial holdings, not capital flows; NAV baseline
 * availability must still be checked by the caller using the cash projection.
 */
/** A reversed managed trade affects every day from cash booking through trade. */
export function isReversedSecuritiesSettlement(
  order: Pick<ClassificationOrder, 'type' | 'date'>,
  openingDate: string | undefined,
  settlementDate: string | undefined,
  startDate: string,
  endDate: string
): boolean {
  return (
    (order.type === 'BUY' || order.type === 'SELL') &&
    openingDate !== undefined &&
    order.date >= openingDate &&
    settlementDate !== undefined &&
    settlementDate < order.date &&
    settlementDate <= endDate &&
    order.date >= startDate
  );
}

export function classifyCashEvents(
  input: CashClassificationInput
): DailyCashClassification[] {
  return classifyCashEventsInternal(input, new Map());
}

export interface CashPendingSettlementValuation {
  byDate: ReadonlyMap<string, NativeAmount[] | null>;
  verifiedByOrderId: ReadonlyMap<string, VerifiedPendingSettlement>;
}

/** Opt-in only for callers that value the pending component in every NAV.
 * The ordinary cash classifier deliberately keeps its fail-closed contract.
 */
export function classifyCashEventsForValuation(
  input: CashClassificationInput,
  allowDeferredSettlements: boolean
): {
  classifications: DailyCashClassification[];
  pendingSettlementValuation: CashPendingSettlementValuation;
} {
  const index = buildPendingSettlementIndex(input);
  const verifiedByOrderId = new Map(
    (allowDeferredSettlements ? index.verified : []).map((entry) => [
      entry.orderId,
      entry
    ])
  );
  const rejected = new Set([
    ...index.rejectedOrderIds,
    ...index.verified
      .filter(({ orderId }) => !verifiedByOrderId.has(orderId))
      .map(({ orderId }) => orderId)
  ]);
  const orders = new Map(input.orders.map((order) => [order.id, order]));
  const relatedEvents = new Map<string, ClassificationCashEvent[]>();
  for (const event of input.events) {
    if (event.orderId !== null && rejected.has(event.orderId)) {
      const entries = relatedEvents.get(event.orderId) ?? [];
      entries.push(event);
      relatedEvents.set(event.orderId, entries);
    }
  }

  // Unknown is not zero. Mark the known affected interval inclusively;
  // without a unique matching cash leg there is no verified end date.
  const blockedDeltas = new Map<string, number>();
  const addDelta = (date: string, delta: number) => {
    blockedDeltas.set(date, (blockedDeltas.get(date) ?? 0) + delta);
  };
  for (const id of rejected) {
    const order = orders.get(id);
    if (!order) throw new TypeError('Missing rejected settlement order');
    const related = relatedEvents.get(id) ?? [];
    const linked =
      related.length === 1 &&
      related[0].id === order.cashEventId &&
      related[0].accountId === order.accountId
        ? related[0]
        : undefined;
    const earliest = related.reduce(
      (date, event) => (event.date < date ? event.date : date),
      order.date
    );
    const first = earliest < input.startDate ? input.startDate : earliest;
    const latest = linked
      ? linked.date > order.date
        ? linked.date
        : order.date
      : input.endDate;
    const last = latest > input.endDate ? input.endDate : latest;
    if (first > last) continue;
    addDelta(first, 1);
    if (last < input.endDate) {
      const next = civilDate(last);
      next.setUTCDate(next.getUTCDate() + 1);
      addDelta(next.toISOString().slice(0, 10), -1);
    }
  }

  const byDate = new Map<string, NativeAmount[] | null>();
  let blocked = 0;
  const classifications = classifyCashEventsInternal(
    input,
    verifiedByOrderId
  ).map((day): DailyCashClassification => {
    blocked += blockedDeltas.get(day.date) ?? 0;
    const pendingUnavailable =
      blocked > 0 ||
      day.items.some(({ issues }) =>
        issues.includes('ORDER_SETTLEMENT_PENDING_OR_MISSING')
      );
    byDate.set(
      day.date,
      pendingUnavailable
        ? null
        : allowDeferredSettlements
          ? (index.byDate.get(day.date) ?? null)
          : []
    );
    if (byDate.get(day.date) !== null) return day;
    return {
      ...day,
      classification: 'unclassified',
      coverage: 'unavailable',
      externalFlows: null
    };
  });

  return {
    classifications,
    pendingSettlementValuation: { byDate, verifiedByOrderId }
  };
}

function classifyCashEventsInternal(
  input: CashClassificationInput,
  verifiedDeferredOrders: ReadonlyMap<string, VerifiedPendingSettlement>
): DailyCashClassification[] {
  const start = civilDate(input.startDate);
  const end = civilDate(input.endDate);
  if (start > end) throw new RangeError('Reversed classification range');
  const accounts = unique(input.accounts);
  const orders = unique(input.orders);
  const events = unique(input.events);
  if (input.accountIds?.some((id) => !accounts.has(id)))
    throw new TypeError('Unknown scoped account');
  const included = (id: string) => {
    const account = accounts.get(id);
    return (
      !!account &&
      !account.excluded &&
      (!input.accountIds || input.accountIds.includes(id))
    );
  };
  const cashIncluded = (id: string) =>
    included(id) &&
    accounts.get(id)?.cashState?.includeCashInPortfolio !== false;
  const items: CashClassificationItem[] = [];
  const inRange = (date: string) =>
    date >= input.startDate && date <= input.endDate;

  for (const account of input.accounts) {
    if (account.userId !== input.userId)
      throw new TypeError('Account ownership mismatch');
    if (account.cashState) {
      civilDate(account.cashState.openingDate);
      decimal(account.cashState.openingBalance);
      if (cashIncluded(account.id) && inRange(account.cashState.openingDate)) {
        items.push(
          item(account.cashState.openingDate, 'opening', [account.id])
        );
      }
    }
  }
  for (const order of input.orders) {
    civilDate(order.date);
    if (order.userId !== input.userId)
      throw new TypeError('Order ownership mismatch');
    if (order.accountId != null && !accounts.has(order.accountId))
      throw new TypeError('Unknown order account');
  }
  for (const event of input.events) {
    if (event.userId !== input.userId || !accounts.has(event.accountId))
      throw new TypeError('Cash event ownership or account mismatch');
    civilDate(event.date);
    decimal(event.value);
    if (decimal(event.fee).lt(0)) throw new TypeError('Negative cash fee');

    if (
      event.economicClassification !== null &&
      !CASH_MOVEMENT_CLASSIFICATIONS.includes(event.economicClassification)
    ) {
      throw new TypeError('Invalid economic cash classification');
    }

    if (
      event.economicClassification !== null &&
      (event.type !== 'MOVEMENT' ||
        event.orderId !== null ||
        event.transferId !== null ||
        hasMetadata(event))
    ) {
      throw new TypeError('Classification on non-manual cash event');
    }
  }

  function item(
    date: string,
    kind: CashClassificationItem['kind'],
    accountIds: string[],
    group: readonly ClassificationCashEvent[] = [],
    order?: ClassificationOrder
  ): CashClassificationItem {
    return {
      date,
      kind,
      sources: {
        accountIds: [...new Set(accountIds)].sort(),
        cashEventIds: group.map(({ id }) => id).sort(),
        orderIds: order ? [order.id] : [],
        transferId: group[0]?.transferId ?? null,
        cashRevisions: [...new Set(accountIds)].sort().flatMap((accountId) => {
          const state = accounts.get(accountId)?.cashState;
          return state ? [{ accountId, revision: state.revision }] : [];
        })
      },
      cashChanges: group.flatMap((event) => {
        const currency = accounts.get(event.accountId)?.cashState?.currency;
        return currency && event.type === 'MOVEMENT'
          ? [
              {
                accountId: event.accountId,
                currency,
                amount: decimal(event.value).minus(event.fee).toFixed()
              }
            ]
          : [];
      }),
      externalFlows: [],
      costs: [],
      classification: 'complete',
      coverage: 'verified',
      reconciliation: 'none',
      issues: []
    };
  }
  function fail(
    result: CashClassificationItem,
    issue: string,
    unclassified = true
  ) {
    result.externalFlows = null;
    result.coverage = 'unavailable';
    if (unclassified) result.classification = 'unclassified';
    result.issues.push(issue);
    return result;
  }
  function validEvent(event: ClassificationCashEvent): boolean {
    const account = accounts.get(event.accountId);
    const state = account?.cashState;
    return (
      event.userId === input.userId &&
      !!state &&
      state.currency === account.currency &&
      event.date >= state.openingDate &&
      Number.isSafeInteger(event.sequence) &&
      event.sequence >= 0
    );
  }
  function ledgerCurrency(accountId: string): string {
    const state = accounts.get(accountId)?.cashState;
    if (!state) throw new TypeError('Missing managed cash state');
    return state.currency;
  }
  function hasMetadata(event: ClassificationCashEvent) {
    return [
      event.transferCounterpartyAccountId,
      event.transferCounterpartyMode,
      event.transferCounterpartyAmount,
      event.transferCounterpartyCurrency
    ].some((value) => value != null);
  }
  function matches(
    event: ClassificationCashEvent,
    other: ClassificationCashEvent
  ): boolean {
    return (
      event.transferCounterpartyAccountId === other.accountId &&
      event.transferCounterpartyMode === 'CASH' &&
      event.transferCounterpartyCurrency ===
        accounts.get(other.accountId)?.cashState?.currency &&
      event.transferCounterpartyAmount != null &&
      decimal(event.transferCounterpartyAmount).eq(other.value)
    );
  }

  const groups = new Map<string, ClassificationCashEvent[]>();
  for (const event of input.events) {
    if (event.transferId) {
      const group = groups.get(event.transferId) ?? [];
      group.push(event);
      groups.set(event.transferId, group);
      continue;
    }
    if (
      !cashIncluded(event.accountId) &&
      !(event.orderId && included(orders.get(event.orderId)?.accountId ?? ''))
    )
      continue;
    if (!inRange(event.date)) continue;
    const order = event.orderId ? orders.get(event.orderId) : undefined;
    const result = item(
      event.date,
      'manual',
      [event.accountId],
      [event],
      order
    );
    items.push(result);
    if (!validEvent(event) || hasMetadata(event)) {
      fail(result, 'INVALID_EVENT_RELATIONSHIP');
      continue;
    }
    const currency = ledgerCurrency(event.accountId);
    if (event.type === 'CHECKPOINT') {
      result.kind = 'checkpoint';
      result.reconciliation = 'unresolved';
      if (event.orderId || !decimal(event.fee).eq(0))
        fail(result, 'INVALID_CHECKPOINT');
      result.issues.push('RECONCILIATION_UNRESOLVED');
      continue;
    }
    if (!event.orderId) {
      result.costs.push({
        source: 'cashFee',
        currency,
        amount: decimal(event.fee).toFixed()
      });
      switch (event.economicClassification) {
        case 'EXTERNAL_CAPITAL':
          result.externalFlows = [
            { currency, amount: decimal(event.value).toFixed() }
          ];
          break;
        case 'INCOME':
          result.kind = 'income';
          result.externalFlows = [{ currency, amount: '0' }];
          break;
        case 'EXPENSE':
          result.kind = 'expense';
          result.externalFlows = [{ currency, amount: '0' }];
          break;
        default:
          fail(result, 'UNCLASSIFIED_MANUAL_MOVEMENT');
      }
      continue;
    }
    if (
      order?.userId !== input.userId ||
      order.accountUserId !== input.userId ||
      order.accountId !== event.accountId ||
      order.cashEventId !== event.id ||
      (order.date !== event.date &&
        verifiedDeferredOrders.get(order.id)?.settlementDate !== event.date) ||
      !decimal(event.fee).eq(0)
    ) {
      fail(result, 'ORDER_RELATIONSHIP_MISMATCH');
      continue;
    }
    if (!['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE'].includes(order.type)) {
      fail(result, 'UNSUPPORTED_ORDER_TYPE');
      continue;
    }
    const orderCurrency = order.currency ?? order.symbolCurrency;
    // Deferred costs are recognized at negotiation, not again at settlement.
    if (order.date === event.date) {
      result.costs.push(...orderCosts(order, orderCurrency));
    }
    if (
      [order.quantity, order.unitPrice, order.fee, order.tax].some((value) =>
        decimal(value).lt(0)
      )
    ) {
      fail(result, 'INVALID_ORDER_AMOUNT');
      continue;
    }
    if (orderCurrency !== currency) {
      fail(result, 'ORDER_FX_SETTLEMENT_UNVERIFIABLE', false);
      continue;
    }
    const principal = decimal(order.quantity)
      .mul(order.unitPrice)
      .mul(['BUY', 'FEE'].includes(order.type) ? -1 : 1);
    const expected = principal.minus(order.fee).minus(order.tax);
    if (
      !matchesSettledAmount(expected.toString(), event.value, orderCurrency)
    ) {
      fail(result, 'ORDER_CASH_AMOUNT_MISMATCH', false);
      continue;
    }
    if (!included(event.accountId)) {
      fail(result, 'UNSUPPORTED_COMPONENT_BOUNDARY');
      continue;
    }
    result.kind = ['DIVIDEND', 'INTEREST'].includes(order.type)
      ? 'income'
      : order.type === 'FEE'
        ? 'expense'
        : 'internal';
    result.externalFlows = [{ currency, amount: '0' }];
    if (!cashIncluded(event.accountId)) {
      result.kind = 'boundary';
      result.externalFlows = [
        { currency, amount: decimal(event.value).neg().toFixed() }
      ];
    }
  }

  for (const group of groups.values()) {
    group.sort((left, right) => left.id.localeCompare(right.id));
    const accountIds = [
      ...new Set(
        group.flatMap((event) => [
          event.accountId,
          ...(event.transferCounterpartyAccountId
            ? [event.transferCounterpartyAccountId]
            : [])
        ])
      )
    ];
    if (!accountIds.some(cashIncluded)) continue;
    const dates = [...new Set(group.map(({ date }) => date))]
      .filter(inRange)
      .sort();
    for (const date of dates) {
      const result = item(date, 'transfer', accountIds, group);
      items.push(result);
      if (
        group.some(
          (event) =>
            !validEvent(event) || event.type !== 'MOVEMENT' || event.orderId
        ) ||
        group.some((event) => event.date !== date)
      ) {
        fail(result, 'INVALID_TRANSFER');
        continue;
      }
      if (group.length === 2) {
        const [left, right] = group;
        if (
          left.accountId === right.accountId ||
          decimal(left.value).eq(0) ||
          decimal(right.value).eq(0) ||
          decimal(left.value).s === decimal(right.value).s ||
          (ledgerCurrency(left.accountId) === ledgerCurrency(right.accountId) &&
            !decimal(left.value).plus(right.value).eq(0)) ||
          ((hasMetadata(left) || hasMetadata(right)) &&
            !(matches(left, right) && matches(right, left)))
        ) {
          fail(result, 'TRANSFER_METADATA_CONFLICT');
          continue;
        }
        result.transferPrincipal = group.map((event) => ({
          currency: ledgerCurrency(event.accountId),
          amount: decimal(event.value).toFixed()
        }));
        result.costs = group
          .filter(
            (event) =>
              cashIncluded(event.accountId) && !decimal(event.fee).eq(0)
          )
          .map((event) => ({
            source: 'cashFee',
            currency: ledgerCurrency(event.accountId),
            amount: decimal(event.fee).toFixed()
          }));
        result.externalFlows = group
          .filter((event) => cashIncluded(event.accountId))
          .map((event) => ({
            currency: ledgerCurrency(event.accountId),
            amount: group.every((half) => cashIncluded(half.accountId))
              ? '0'
              : decimal(event.value).toFixed()
          }));
      } else if (group.length === 1) {
        const event = group[0];
        const other = accounts.get(event.transferCounterpartyAccountId ?? '');
        if (
          !decimal(event.fee).eq(0) ||
          !other ||
          other.id === event.accountId ||
          event.transferCounterpartyMode !== 'LEGACY' ||
          !event.transferCounterpartyCurrency ||
          event.transferCounterpartyCurrency !== other.currency ||
          event.transferCounterpartyAmount == null ||
          decimal(event.transferCounterpartyAmount).eq(0) ||
          decimal(event.value).eq(0) ||
          decimal(event.transferCounterpartyAmount).s ===
            decimal(event.value).s ||
          (other.cashState && other.cashState.openingDate <= date)
        ) {
          fail(result, 'TRANSFER_COUNTERPART_MISSING');
          continue;
        }
        result.externalFlows = cashIncluded(event.accountId)
          ? [
              {
                currency: ledgerCurrency(event.accountId),
                amount: cashIncluded(other.id)
                  ? '0'
                  : decimal(event.value).toFixed()
              }
            ]
          : [
              {
                currency: other.currency,
                amount: decimal(event.transferCounterpartyAmount).toFixed()
              }
            ];
        if (cashIncluded(other.id))
          fail(result, 'LEGACY_CASH_COVERAGE_UNVERIFIABLE', false);
      } else {
        fail(result, 'TRANSFER_INVALID_CARDINALITY');
      }
    }
  }

  function orderCosts(
    order: ClassificationOrder,
    currency: string
  ): CashClassificationItem['costs'] {
    return [
      { source: 'orderFee', currency, amount: decimal(order.fee).toFixed() },
      { source: 'orderTax', currency, amount: decimal(order.tax).toFixed() }
    ];
  }

  const classifiedOrderIds = new Set(
    items.flatMap((entry) => entry.sources.orderIds)
  );

  for (const order of input.orders) {
    if (
      !inRange(order.date) ||
      !(order.accountId == null ? !input.accountIds : included(order.accountId))
    )
      continue;
    const event = order.cashEventId ? events.get(order.cashEventId) : undefined;
    const deferred = verifiedDeferredOrders.get(order.id);
    if (deferred && event) {
      const result = item(
        order.date,
        'internal',
        [deferred.accountId],
        [],
        order
      );
      // The persisted cash event is evidence, not a cash leg on trade day.
      result.sources.cashEventIds = [event.id];
      result.costs = orderCosts(order, deferred.currency);
      result.externalFlows = [{ currency: deferred.currency, amount: '0' }];
      items.push(result);
      continue;
    }
    if (
      event?.orderId !== order.id ||
      event.date !== order.date ||
      !classifiedOrderIds.has(order.id)
    ) {
      items.push(
        fail(
          item(
            order.date,
            'unavailable',
            order.accountId ? [order.accountId] : [],
            [],
            order
          ),
          'ORDER_CASH_EFFECT_MISSING'
        )
      );
    }
  }

  // A trade changes holdings before its cash leg is booked. Until a
  // receivable/payable is represented in NAV, do not certify that gap.
  for (const order of input.orders) {
    if (!order.accountId || !included(order.accountId)) continue;
    if (verifiedDeferredOrders.has(order.id)) continue;
    const event = order.cashEventId ? events.get(order.cashEventId) : undefined;
    const settlementDate = event?.orderId === order.id ? event.date : undefined;
    if (
      settlementDate !== undefined &&
      isReversedSecuritiesSettlement(
        order,
        accounts.get(order.accountId)?.cashState?.openingDate,
        settlementDate,
        input.startDate,
        input.endDate
      )
    ) {
      const first =
        settlementDate < input.startDate ? input.startDate : settlementDate;
      const last = order.date > input.endDate ? input.endDate : order.date;
      for (const date of days(civilDate(first), civilDate(last))) {
        items.push(
          fail(
            item(date, 'unavailable', [order.accountId], [], order),
            'ORDER_SETTLEMENT_PENDING_OR_MISSING'
          )
        );
      }
      continue;
    }
    if (
      !isPendingSecuritiesTrade(
        order,
        accounts.get(order.accountId)?.cashState?.openingDate,
        settlementDate,
        input.startDate
      ) ||
      (settlementDate !== undefined && settlementDate <= order.date)
    )
      continue;

    const first = order.date < input.startDate ? input.startDate : order.date;
    const last =
      settlementDate && settlementDate < input.endDate
        ? settlementDate
        : input.endDate;
    for (const date of days(civilDate(first), civilDate(last))) {
      if (date === order.date) continue;
      items.push(
        fail(
          item(date, 'unavailable', [order.accountId], [], order),
          'ORDER_SETTLEMENT_PENDING_OR_MISSING'
        )
      );
    }
  }

  const itemsByDate = new Map<string, CashClassificationItem[]>();

  for (const entry of items) {
    const dailyItems = itemsByDate.get(entry.date);

    if (dailyItems) {
      dailyItems.push(entry);
    } else {
      itemsByDate.set(entry.date, [entry]);
    }
  }

  return Array.from(days(start, end), (date) => {
    const dailyItems = (itemsByDate.get(date) ?? []).sort((a, b) =>
      JSON.stringify(a.sources).localeCompare(JSON.stringify(b.sources))
    );
    const classification = dailyItems.some(
      (entry) => entry.classification === 'unclassified'
    )
      ? 'unclassified'
      : 'complete';
    const coverage = dailyItems.some(
      (entry) => entry.coverage === 'unavailable'
    )
      ? 'unavailable'
      : 'verified';
    const reconciliation = dailyItems.some(
      (entry) => entry.reconciliation === 'unresolved'
    )
      ? 'unresolved'
      : 'none';
    const sums = new Map<string, Big>();
    for (const entry of dailyItems)
      for (const flow of entry.externalFlows ?? [])
        sums.set(
          flow.currency,
          (sums.get(flow.currency) ?? new Big(0)).plus(flow.amount)
        );
    return {
      date,
      items: dailyItems,
      classification,
      coverage,
      reconciliation,
      externalFlows:
        classification === 'complete' &&
        coverage === 'verified' &&
        reconciliation === 'none'
          ? [...sums]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([currency, amount]) => ({
                currency,
                amount: amount.toFixed()
              }))
          : null
    };
  });
}

function decimal(value: string): Big {
  if (typeof value !== 'string')
    throw new TypeError('Expected a decimal string');
  return new Big(value);
}

function unique<T extends { id: string }>(
  records: readonly T[]
): Map<string, T> {
  const map = new Map(records.map((record) => [record.id, record]));
  if (map.size !== records.length)
    throw new TypeError('Duplicate source identifiers');
  return map;
}

function civilDate(value: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new TypeError('Expected a civil date');
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new RangeError('Invalid civil date');
  return parsed;
}

function* days(start: Date, end: Date): Generator<string> {
  for (const date = start; date <= end; date.setUTCDate(date.getUTCDate() + 1))
    yield date.toISOString().slice(0, 10);
}
