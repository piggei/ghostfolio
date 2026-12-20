import { BadRequestException } from '@nestjs/common';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import { questradeInstrumentKey } from './questrade-instrument-resolver';
import type { QuestradeListing } from './questrade-instrument-resolver';
import type { QuestradePreviewCoordinator } from './questrade-preview';

export type QuestradeSelectionPreview = Awaited<
  ReturnType<QuestradePreviewCoordinator['preview']>
>;

const FORMAT = 'QUESTRADE_ACCOUNT_ACTIVITY';
const HASH = /^[a-f0-9]{64}$/;

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Stable source key, compatible with the broker import key namespace. */
export function questradeSourceKey(
  sourceAccount: string,
  rowHash: string
): string {
  return hash([FORMAT, sourceAccount, rowHash]);
}

/** Order stores Float, unlike the decimal ledger. Reject a lossy conversion. */
export function questradeOrderNumber(value: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || !new Big(String(number)).eq(value)) {
    throw new BadRequestException(
      'Questrade order exceeds numeric storage precision.'
    );
  }
  return number;
}

export interface QuestradeFinancialOperation {
  rowHash: string;
  sourceLine: number;
  sourceTimestamp: string;
  settlementTimestamp: string;
  listing: QuestradeListing;
  existingProfileId: string | null;
  order: {
    type: 'BUY' | 'SELL';
    date: string;
    currency: string;
    quantity: string;
    unitPrice: string;
    fee: string;
    tax: '0';
  };
  gross: string;
  cash: {
    type: 'MOVEMENT';
    operationDate: string;
    settlementDate: string;
    amount: string;
    fee: '0';
  };
  provenance: {
    key: string;
    fingerprint: string;
    cashReference: string;
    details: {
      identitySource: 'ROW_HASH';
      orderIdentity: '';
      operationDate: string;
      valueDate: string;
      currency: string;
      sourceType: string;
      amount: string;
      originalAmount: '0';
      netAmount: string;
      commission: string;
      sourceTimestamp: string;
      settlementTimestamp: string;
    };
  };
}

/**
 * Internal, pure Q04 boundary: accepts a server-built Q03 preview only.
 * This draft is NOT an execution authorization. It contains no persistent
 * order IDs or output fingerprints. Q05 must recheck the account, profiles,
 * previous imports, existing activities and ledger projection under locks.
 */
export function buildQuestradeFinancialDraft(
  preview: QuestradeSelectionPreview
) {
  const selection = preview.selection;
  const account = selection?.account;
  const group = preview.report.groups.find(
    (item) => item.key === selection?.groupKey
  );
  if (
    preview.format !== FORMAT ||
    !selection?.selectionComplete ||
    selection.issues.length ||
    !selection.useOperationDate ||
    !HASH.test(selection.digest) ||
    !group ||
    !account?.cash ||
    !['CAD', 'USD'].includes(group.currency) ||
    account.currency !== group.currency ||
    account.cash.currency !== group.currency ||
    preview.unassignedLines.length
  ) {
    throw new BadRequestException(
      'Complete the Questrade selection before financial planning.'
    );
  }
  const currency = group.currency;
  const excluded = new Set(selection.excluded);
  const seen = new Set<string>();
  const operations: QuestradeFinancialOperation[] = [];
  let grossTotal = new Big(0);
  let feeTotal = new Big(0);
  let netTotal = new Big(0);
  let excludedNet = new Big(0);
  for (const row of group.rows) {
    const fail = (reason: string): never => {
      throw new BadRequestException(`Questrade row ${row.line}: ${reason}`);
    };
    if (
      !row.rowHash ||
      !HASH.test(row.rowHash) ||
      seen.has(row.rowHash) ||
      row.groupKey !== group.key ||
      row.canonicalValues.Currency !== currency ||
      row.sourceValues['Account #'] !== group.sourceAccount
    ) {
      fail('Invalid or ambiguous source identity.');
    }
    const rowHash = row.rowHash!;
    seen.add(rowHash);
    if (excluded.has(rowHash)) {
      if (row.status !== 'UNSUPPORTED' || row.net === null)
        fail('Invalid exclusion.');
      excludedNet = excludedNet.plus(row.net!);
      continue;
    }
    if (
      row.status !== 'TRADE_CANDIDATE' ||
      (row.kind !== 'BUY' && row.kind !== 'SELL') ||
      !row.operationDate ||
      !row.valueDate ||
      row.operationDate < account.cash.openingDate ||
      row.valueDate < row.operationDate ||
      row.quantity === null ||
      row.price === null ||
      row.fee === null ||
      row.commission === null ||
      row.gross === null ||
      row.net === null
    ) {
      fail('Incomplete trade.');
    }
    const type = row.kind as 'BUY' | 'SELL';
    const operationDate = row.operationDate!;
    const settlementDate = row.valueDate!;
    const sourceTimestamp = row.canonicalValues['Transaction Date'];
    const settlementTimestamp = row.canonicalValues['Settlement Date'];
    if (
      !sourceTimestamp ||
      !settlementTimestamp ||
      sourceTimestamp.slice(0, 10) !== operationDate ||
      settlementTimestamp.slice(0, 10) !== settlementDate
    )
      fail('Inconsistent source dates.');
    const quantity = new Big(row.quantity!);
    const price = new Big(row.price!);
    const fee = new Big(row.fee!);
    const gross = new Big(row.gross!);
    const net = new Big(row.net!);
    const principal = quantity.mul(price).mul(type === 'BUY' ? -1 : 1);
    if (
      !quantity.gt(0) ||
      !price.gt(0) ||
      fee.lt(0) ||
      !fee.neg().eq(row.commission!) ||
      (type === 'BUY' ? !gross.lt(0) : !gross.gt(0)) ||
      !principal.round(2, Big.roundHalfUp).eq(gross) ||
      !gross.minus(fee).eq(net) ||
      ![gross, fee, net].every((amount) =>
        amount.eq(amount.round(2, Big.roundHalfUp))
      )
    ) {
      fail('Inconsistent trade amounts.');
    }
    // The existing writer computes signed quantity * price - fee, THEN rounds
    // to cents. Rounding gross first is not equivalent at every half-cent tie.
    if (!principal.minus(fee).round(2, Big.roundHalfUp).eq(net)) {
      fail('Source net differs from the order cash effect.');
    }
    // Validate the future Float storage boundary without converting the draft
    // to binary floating point. The writer must use the same checked conversion.
    for (const value of [quantity, price, fee])
      questradeOrderNumber(value.toFixed());
    const instrumentKey = questradeInstrumentKey(
      row.sourceValues.Symbol,
      currency
    );
    const resolution = selection.instruments.find(
      (item) => item.key === instrumentKey
    );
    const listing = resolution?.candidates.find(
      (item) => item.key === resolution.selected
    );
    const catalog = selection.catalog.find((item) => item.key === listing?.key);
    if (
      resolution?.status !== 'CONFIRMED' ||
      listing?.dataSource !== 'YAHOO' ||
      listing.currency !== currency ||
      !['STOCK', 'ETF'].includes(listing.assetSubClass) ||
      !catalog ||
      !['NEW_PROFILE', 'EXISTING_PROFILE'].includes(catalog.status)
    ) {
      fail('Instrument confirmation or catalog evidence is missing.');
    }
    if (
      catalog!.status === 'EXISTING_PROFILE' &&
      (!catalog!.profile?.id ||
        !catalog!.profile.isActive ||
        catalog!.profile.symbol !== listing!.symbol ||
        catalog!.profile.currency !== currency ||
        (catalog!.profile.assetSubClass !== null &&
          catalog!.profile.assetSubClass !== listing!.assetSubClass))
    ) {
      fail('Existing profile is incompatible.');
    }
    const key = questradeSourceKey(group.sourceAccount, rowHash);
    operations.push({
      rowHash,
      sourceLine: row.line,
      sourceTimestamp: sourceTimestamp!,
      settlementTimestamp: settlementTimestamp!,
      listing: { ...listing! },
      existingProfileId:
        catalog!.status === 'EXISTING_PROFILE' ? catalog!.profile!.id : null,
      order: {
        type,
        date: operationDate,
        currency,
        quantity: quantity.toFixed(),
        unitPrice: price.toFixed(),
        fee: fee.toFixed(),
        tax: '0'
      },
      gross: gross.toFixed(),
      cash: {
        type: 'MOVEMENT',
        operationDate,
        settlementDate,
        amount: net.toFixed(),
        fee: '0'
      },
      provenance: {
        key,
        fingerprint: rowHash,
        cashReference: `broker:${key}`,
        details: {
          identitySource: 'ROW_HASH',
          orderIdentity: '',
          operationDate,
          valueDate: settlementDate,
          currency,
          sourceType: row.sourceValues.Action,
          amount: gross.toFixed(),
          originalAmount: '0',
          netAmount: net.toFixed(),
          commission: fee.neg().toFixed(),
          sourceTimestamp: sourceTimestamp!,
          settlementTimestamp: settlementTimestamp!
        }
      }
    });
    grossTotal = grossTotal.plus(gross);
    feeTotal = feeTotal.plus(fee);
    netTotal = netTotal.plus(net);
  }
  const observedNet = netTotal.plus(excludedNet);
  const totals = selection.totals;
  if (
    !operations.length ||
    [...excluded].some((key) => !seen.has(key)) ||
    totals.currency !== currency ||
    totals.candidateGross !== grossTotal.toFixed() ||
    totals.candidateFee !== feeTotal.toFixed() ||
    totals.candidateNet !== netTotal.toFixed() ||
    totals.excludedNet !== excludedNet.toFixed() ||
    totals.unresolvedNet !== '0' ||
    totals.observedNet !== observedNet.toFixed() ||
    group.observedNet !== observedNet.toFixed()
  ) {
    throw new BadRequestException(
      'Questrade draft does not reconcile with the selected source group.'
    );
  }
  // Stable presentation order. An arbitrary tie-breaker is NOT evidence of
  // intraday execution order and must not be used to certify available cash.
  operations.sort(
    (a, b) =>
      a.sourceTimestamp.localeCompare(b.sourceTimestamp) ||
      a.rowHash.localeCompare(b.rowHash)
  );
  const byDay = new Map<string, QuestradeFinancialOperation[]>();
  for (const operation of operations) {
    const day = operation.order.date;
    const items = byDay.get(day) ?? [];
    items.push(operation);
    byDay.set(day, items);
  }
  const sameDayOrderUnverified = [...byDay.entries()]
    .filter(
      ([, items]) =>
        items.length > 1 &&
        (items.some((item) => item.sourceTimestamp.length === 10) ||
          new Set(items.map((item) => item.sourceTimestamp)).size !==
            items.length)
    )
    .map(([day]) => day)
    .sort();
  return {
    format: FORMAT,
    mode: 'FINANCIAL_DRAFT' as const,
    executionAllowed: false as const,
    accountingCoverage: 'UNVERIFIED' as const,
    accountId: account.id,
    groupKey: group.key,
    currency,
    accountRevision: account.cash.revision,
    selectionDigest: selection.digest,
    datePolicy: 'OPERATION_DATE' as const,
    operations,
    sameDayOrderUnverified,
    totals: {
      observedNet: observedNet.toFixed(),
      candidateGross: grossTotal.toFixed(),
      candidateFee: feeTotal.toFixed(),
      candidateNet: netTotal.toFixed(),
      excludedNet: excludedNet.toFixed(),
      unresolvedNet: '0'
    }
  };
}
