import { BadRequestException } from '@nestjs/common';
import { Big } from 'big.js';

import type {
  buildQuestradeFinancialDraft,
  QuestradeFinancialOperation
} from './questrade-financial-planner';

export type QuestradeReconciliationDraft = Pick<
  ReturnType<typeof buildQuestradeFinancialDraft>,
  'accountId' | 'currency' | 'operations' | 'totals'
>;

export interface QuestradeStoredOrder {
  id: string;
  userId: string;
  accountId: string | null;
  accountUserId: string | null;
  date: Date;
  type: string;
  quantity: number;
  unitPrice: number;
  fee: number;
  tax: number;
  currency: string | null;
  symbolProfileId: string;
  SymbolProfile: { symbol: string; dataSource: string; currency: string };
}

export interface QuestradeStoredCash {
  userId: string;
  accountId: string;
  importReference: string | null;
  orderId: string | null;
  date: Date;
  type: string;
  value: { toString(): string };
  fee: { toString(): string };
  economicClassification: string | null;
  transferId: string | null;
}

export interface QuestradeStoredRecord {
  userId: string;
  accountId: string;
  key: string;
  fingerprint: string;
  orderId: string | null;
  cashReference: string;
  details: unknown;
}

/** Internal snapshot. Never accept it from a client or expose it verbatim. */
export interface QuestradeReconciliationSnapshot {
  userId: string;
  accountId: string;
  records: QuestradeStoredRecord[];
  orders: QuestradeStoredOrder[];
  cash: QuestradeStoredCash[];
}

export type QuestradeOutputFingerprint = (
  order: QuestradeStoredOrder,
  event: QuestradeStoredCash
) => string;

export type QuestradeReconciliationStatus =
  | 'NEW'
  | 'DUPLICATE'
  | 'DESTINATION_CONFLICT'
  | 'PROVENANCE_CONFLICT'
  | 'OUTPUT_MISSING'
  | 'OUTPUT_CHANGED'
  | 'MANUAL_MATCH'
  | 'MANUAL_CASH_MATCH'
  | 'ORPHAN_CASH';

const HASH = /^[a-f0-9]{64}$/;

function index<T>(items: readonly T[], keyOf: (item: T) => string | null) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    const matches = result.get(key) ?? [];
    matches.push(item);
    result.set(key, matches);
  }
  return result;
}

function detailsOf(record: QuestradeStoredRecord) {
  return record.details &&
    typeof record.details === 'object' &&
    !Array.isArray(record.details)
    ? (record.details as Record<string, unknown>)
    : null;
}

function identity(
  date: string,
  type: string,
  dataSource: string,
  symbol: string
) {
  return JSON.stringify([date, type, dataSource, symbol]);
}

function dateOnly(date: Date) {
  return date.toISOString().slice(0, 10);
}

function matchesOperation(
  operation: QuestradeFinancialOperation,
  order: QuestradeStoredOrder,
  event: QuestradeStoredCash
) {
  const expected = operation.order;
  return (
    order.date.toISOString() === `${expected.date}T00:00:00.000Z` &&
    order.type === expected.type &&
    order.currency === expected.currency &&
    order.SymbolProfile.currency === expected.currency &&
    order.SymbolProfile.symbol === operation.listing.symbol &&
    order.SymbolProfile.dataSource === operation.listing.dataSource &&
    (!operation.existingProfileId ||
      operation.existingProfileId === order.symbolProfileId) &&
    new Big(order.quantity).eq(expected.quantity) &&
    new Big(order.unitPrice).eq(expected.unitPrice) &&
    new Big(order.fee).eq(expected.fee) &&
    new Big(order.tax).eq(expected.tax) &&
    dateOnly(event.date) === operation.cash.operationDate &&
    new Big(event.value.toString()).eq(operation.cash.amount) &&
    new Big(event.fee.toString()).eq(operation.cash.fee)
  );
}

/**
 * Q05-A, read-only reconciliation of an INTERNAL Q04 draft.
 * Supply the shared brokerOutputFingerprint function from the actual writer
 * when wiring this into Q05-B; do not define a second persistence hash here.
 * The result is not an execution token. All reads and checks must be repeated
 * within the eventual serialized import transaction.
 */
export function reconcileQuestradeDraft(
  draft: QuestradeReconciliationDraft,
  snapshot: QuestradeReconciliationSnapshot,
  outputFingerprint: QuestradeOutputFingerprint
) {
  const { accountId, currency, operations } = draft;
  if (
    !snapshot.userId ||
    snapshot.accountId !== accountId ||
    !['CAD', 'USD'].includes(currency) ||
    [...snapshot.records, ...snapshot.orders, ...snapshot.cash].some(
      (item) => item.userId !== snapshot.userId
    ) ||
    operations.some((op) => op.order.currency !== currency)
  ) {
    throw new BadRequestException('Invalid Questrade reconciliation scope.');
  }
  const records = index(snapshot.records, (item) => item.key);
  const recordOrders = index(snapshot.records, (item) => item.orderId);
  const recordReferences = index(
    snapshot.records,
    (item) => item.cashReference
  );
  const orders = index(snapshot.orders, (item) => item.id);
  const cash = index(snapshot.cash, (item) => item.importReference);
  const cashOrders = index(snapshot.cash, (item) => item.orderId);
  const repeated = index(operations, (op) => op.provenance.key);

  function verify(
    record: QuestradeStoredRecord
  ): QuestradeReconciliationStatus {
    const details = detailsOf(record);
    if (
      details?.identitySource !== 'ROW_HASH' ||
      details.orderIdentity !== '' ||
      !HASH.test(record.key) ||
      !HASH.test(record.fingerprint) ||
      record.cashReference !== `broker:${record.key}`
    ) {
      return 'PROVENANCE_CONFLICT';
    }
    const foundOrders = record.orderId
      ? (orders.get(record.orderId) ?? [])
      : [];
    const events = (cash.get(record.cashReference) ?? []).filter(
      (event) => event.accountId === accountId
    );
    if (!foundOrders.length || !events.length) return 'OUTPUT_MISSING';
    if (
      foundOrders.length !== 1 ||
      events.length !== 1 ||
      recordOrders.get(record.orderId!)?.length !== 1 ||
      recordReferences.get(record.cashReference)?.length !== 1
    ) {
      return 'PROVENANCE_CONFLICT';
    }
    const [order] = foundOrders;
    const [event] = events;
    if (
      order.accountId !== accountId ||
      order.accountUserId !== snapshot.userId ||
      event.orderId !== order.id ||
      cashOrders.get(order.id)?.length !== 1 ||
      event.type !== 'MOVEMENT' ||
      event.transferId !== null ||
      event.economicClassification !== null ||
      typeof details.outputFingerprint !== 'string' ||
      !HASH.test(details.outputFingerprint)
    ) {
      return 'OUTPUT_CHANGED';
    }
    try {
      // For a claimed order outside the current report, still check that the
      // stored cash effect and civil dates agree with its source provenance.
      if (
        !['BUY', 'SELL'].includes(order.type) ||
        details.sourceType !== (order.type === 'BUY' ? 'Buy' : 'Sell') ||
        order.currency !== details.currency ||
        order.SymbolProfile.currency !== order.currency ||
        dateOnly(order.date) !== details.operationDate ||
        dateOnly(event.date) !== details.operationDate ||
        typeof details.netAmount !== 'string' ||
        !new Big(event.value.toString()).eq(details.netAmount) ||
        !new Big(event.fee.toString()).eq(0) ||
        details.outputFingerprint !== outputFingerprint(order, event)
      ) {
        return 'OUTPUT_CHANGED';
      }
    } catch {
      return 'OUTPUT_CHANGED';
    }
    return 'DUPLICATE';
  }

  // A different, intact ROW_HASH record may be a genuine separate fill.
  // Only coherent Questrade provenance exempts its order from manual matching.
  const claimed = new Set<string>();
  const recordStatus = new Map<
    QuestradeStoredRecord,
    QuestradeReconciliationStatus
  >();
  for (const record of snapshot.records) {
    if (
      record.accountId !== accountId ||
      detailsOf(record)?.identitySource !== 'ROW_HASH'
    )
      continue;
    const status = verify(record);
    recordStatus.set(record, status);
    if (status === 'DUPLICATE' && record.orderId) claimed.add(record.orderId);
  }

  // A manually entered trade can aggregate several executions. Matching the
  // same listing, day and direction is intentionally conservative: flag it,
  // never infer that it is the same execution or automatically adopt it.
  const manual = new Set(
    snapshot.orders
      .filter(
        (order) => order.accountId === accountId && !claimed.has(order.id)
      )
      .map((order) =>
        identity(
          dateOnly(order.date),
          order.type,
          order.SymbolProfile.dataSource,
          order.SymbolProfile.symbol
        )
      )
  );
  const manualCash = new Set(
    snapshot.cash
      .filter(
        (event) =>
          event.accountId === accountId &&
          !event.orderId &&
          event.type === 'MOVEMENT' &&
          event.transferId === null &&
          !event.importReference?.startsWith('broker:')
      )
      .map((event) =>
        JSON.stringify([
          dateOnly(event.date),
          new Big(event.value.toString()).minus(event.fee.toString()).toFixed()
        ])
      )
  );

  const results = operations.map((op) => {
    const { key, fingerprint, cashReference, details } = op.provenance;
    const existing = records.get(key) ?? [];
    let status: QuestradeReconciliationStatus = 'NEW';
    if (repeated.get(key)!.length !== 1) {
      status = 'PROVENANCE_CONFLICT';
    } else if (
      existing.some((record) => record.accountId !== accountId) ||
      (recordReferences.get(cashReference) ?? []).some(
        (record) => record.accountId !== accountId
      ) ||
      (cash.get(cashReference) ?? []).some(
        (event) => event.accountId !== accountId
      )
    ) {
      status = 'DESTINATION_CONFLICT';
    } else if (
      existing.length > 1 ||
      (recordReferences.get(cashReference) ?? []).some(
        (record) => record.key !== key
      )
    ) {
      status = 'PROVENANCE_CONFLICT';
    } else if (existing.length === 1) {
      const record = existing[0];
      const stored = detailsOf(record);
      if (
        record.fingerprint !== fingerprint ||
        record.cashReference !== cashReference ||
        !stored ||
        Object.entries(details).some(
          ([field, value]) => stored[field] !== value
        )
      ) {
        status = 'PROVENANCE_CONFLICT';
      } else {
        status = recordStatus.get(record) ?? verify(record);
      }
      if (status === 'DUPLICATE') {
        const order = orders.get(record.orderId!)![0];
        const event = cash
          .get(cashReference)!
          .find((item) => item.accountId === accountId)!;
        try {
          if (!matchesOperation(op, order, event)) status = 'OUTPUT_CHANGED';
        } catch {
          status = 'OUTPUT_CHANGED';
        }
      }
    } else if ((cash.get(cashReference) ?? []).length) {
      status = 'ORPHAN_CASH';
    } else if (
      manual.has(
        identity(
          op.order.date,
          op.order.type,
          op.listing.dataSource,
          op.listing.symbol
        )
      )
    ) {
      status = 'MANUAL_MATCH';
    } else if (
      [op.cash.operationDate, op.cash.settlementDate].some((date) =>
        manualCash.has(
          JSON.stringify([date, new Big(op.cash.amount).toFixed()])
        )
      )
    ) {
      status = 'MANUAL_CASH_MATCH';
    }
    return {
      key,
      rowHash: op.rowHash,
      sourceLine: op.sourceLine,
      status,
      net: op.cash.amount
    };
  });

  // One currency; all amounts are signed decimal strings. Duplicates are
  // included in the observed candidate net but never in the new cash total.
  let newNet = new Big(0);
  let duplicateNet = new Big(0);
  let conflictNet = new Big(0);
  for (const result of results) {
    if (result.status === 'NEW') newNet = newNet.plus(result.net);
    else if (result.status === 'DUPLICATE')
      duplicateNet = duplicateNet.plus(result.net);
    else conflictNet = conflictNet.plus(result.net);
  }
  const candidateNet = newNet.plus(duplicateNet).plus(conflictNet);
  if (!candidateNet.eq(draft.totals.candidateNet)) {
    throw new BadRequestException(
      'Questrade reconciliation totals differ from the financial draft.'
    );
  }
  return {
    mode: 'RECONCILIATION_DRAFT' as const,
    executionAllowed: false as const,
    accountId,
    currency,
    results,
    newKeys: results
      .filter((result) => result.status === 'NEW')
      .map((result) => result.key),
    duplicateKeys: results
      .filter((result) => result.status === 'DUPLICATE')
      .map((result) => result.key),
    blocked: results.some(
      (result) => result.status !== 'NEW' && result.status !== 'DUPLICATE'
    ),
    totals: {
      candidateNet: candidateNet.toFixed(),
      newNet: newNet.toFixed(),
      duplicateNet: duplicateNet.toFixed(),
      conflictNet: conflictNet.toFixed()
    }
  };
}
