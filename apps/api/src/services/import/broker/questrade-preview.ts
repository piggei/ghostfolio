import { BadRequestException } from '@nestjs/common';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import {
  QuestradeInstrumentResolver,
  questradeInstrumentKey
} from './questrade-instrument-resolver';
import type {
  QuestradeInstrumentResolution,
  QuestradeListing
} from './questrade-instrument-resolver';
import { QuestradeAdapter } from './questrade.adapter';
import type { QuestradeSourceRow } from './questrade.adapter';

export interface QuestradeDestination {
  id: string;
  name: string | null;
  currency: string | null;
  cash: { currency: string; openingDate: string; revision: number } | null;
}

export interface QuestradeCatalogProfile {
  symbol: string;
  id: string;
  currency: string;
  assetClass: string | null;
  assetSubClass: string | null;
  isin: string | null;
  isActive: boolean;
  updatedAt: string;
}

// A private or otherwise unavailable profile is represented only by its symbol.
export type QuestradeCatalogEntry =
  | { symbol: string; status: 'UNAVAILABLE' }
  | { symbol: string; status: 'VISIBLE'; profile: QuestradeCatalogProfile };

export interface QuestradePreviewReader {
  accounts(userId: string): Promise<QuestradeDestination[]>;
  profiles(userId: string, symbols: string[]): Promise<QuestradeCatalogEntry[]>;
}

export interface QuestradePreviewInput {
  csv: string;
  groupKey?: string;
  accountId?: string;
  symbols?: Record<string, string>;
  excluded?: string[];
  useOperationDate?: boolean;
}

export type QuestradePreviewIssue =
  | 'UNASSIGNED_ROWS'
  | 'ACCOUNT_REQUIRED'
  | 'ACCOUNT_INCOMPATIBLE'
  | 'ACCOUNT_TYPE_CONFLICT'
  | 'DATE_POLICY'
  | 'INVALID_ROW'
  | 'AMBIGUOUS_ROW'
  | 'UNSUPPORTED_ROW'
  | 'BEFORE_OPENING'
  | 'FUTURE_OPERATION'
  | 'INSTRUMENT_REQUIRED'
  | 'PROFILE_CONFLICT'
  | 'NO_CANDIDATES';

interface CatalogCheck {
  key: string;
  status: 'NEW_PROFILE' | 'EXISTING_PROFILE' | 'PROFILE_CONFLICT';
  profile?: QuestradeCatalogProfile;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const HASH = /^[a-f0-9]{64}$/;
function validateInput(input: QuestradePreviewInput, userId: string) {
  if (
    !userId ||
    typeof userId !== 'string' ||
    userId.length > 128 ||
    !input ||
    typeof input !== 'object' ||
    (input.groupKey !== undefined &&
      (typeof input.groupKey !== 'string' || !HASH.test(input.groupKey))) ||
    (input.accountId !== undefined &&
      (typeof input.accountId !== 'string' ||
        !input.accountId ||
        input.accountId.length > 128)) ||
    (input.useOperationDate !== undefined &&
      typeof input.useOperationDate !== 'boolean')
  ) {
    throw new BadRequestException('Invalid Questrade preview selection.');
  }
  if (
    input.symbols !== undefined &&
    (!input.symbols ||
      typeof input.symbols !== 'object' ||
      Array.isArray(input.symbols) ||
      Object.keys(input.symbols).length > 5000 ||
      Object.entries(input.symbols).some(
        ([key, value]) =>
          !HASH.test(key) || typeof value !== 'string' || !HASH.test(value)
      ))
  ) {
    throw new BadRequestException('Invalid Questrade instrument choices.');
  }
  if (
    input.excluded !== undefined &&
    (!Array.isArray(input.excluded) ||
      input.excluded.length > 5000 ||
      input.excluded.some(
        (key) => typeof key !== 'string' || !HASH.test(key)
      ) ||
      new Set(input.excluded).size !== input.excluded.length)
  ) {
    throw new BadRequestException('Invalid Questrade exclusions.');
  }
  if (
    (!input.groupKey &&
      (input.accountId ||
        Object.keys(input.symbols ?? {}).length ||
        input.excluded?.length)) ||
    (!input.accountId && Object.keys(input.symbols ?? {}).length)
  ) {
    throw new BadRequestException(
      'Select a Questrade group and destination first.'
    );
  }
}

function compatible(account: QuestradeDestination, currency: string): boolean {
  return (
    ['CAD', 'USD'].includes(currency) &&
    account.currency === currency &&
    account.cash?.currency === currency
  );
}

function catalogCheck(
  candidate: QuestradeListing,
  entry?: QuestradeCatalogEntry
): CatalogCheck {
  if (!entry) return { key: candidate.key, status: 'NEW_PROFILE' };
  if (entry.status === 'UNAVAILABLE')
    return { key: candidate.key, status: 'PROFILE_CONFLICT' };
  const profile = entry.profile;
  // Asset class is portfolio metadata: a bond ETF can legitimately be
  // classified as FIXED_INCOME. Only an incompatible known subtype blocks.
  if (
    !profile.isActive ||
    profile.currency !== candidate.currency ||
    (profile.assetSubClass !== null &&
      profile.assetSubClass !== candidate.assetSubClass)
  ) {
    return { key: candidate.key, status: 'PROFILE_CONFLICT' };
  }
  return { key: candidate.key, status: 'EXISTING_PROFILE', profile };
}

function total(
  rows: readonly QuestradeSourceRow[],
  field: 'gross' | 'fee' | 'net'
): string | null {
  let result = new Big(0);
  for (const row of rows) {
    const value = row[field];
    if (value === null) return null;
    result = result.plus(value);
  }
  return result.toFixed();
}

/** Q03 selection preview only. Not a financial plan or execution authorization. */
export class QuestradePreviewCoordinator {
  constructor(
    private readonly reader: QuestradePreviewReader,
    private readonly resolver: QuestradeInstrumentResolver
  ) {}

  async preview(input: QuestradePreviewInput, userId: string) {
    validateInput(input, userId);
    const report = new QuestradeAdapter().parse(input.csv);
    const group = report.groups.find((item) => item.key === input.groupKey);
    if (input.groupKey && !group)
      throw new BadRequestException('Unknown Questrade source group.');
    const excluded = new Set(input.excluded ?? []);
    if (
      [...excluded].some(
        (key) =>
          !group?.rows.some(
            (row) =>
              row.rowHash === key &&
              row.status === 'UNSUPPORTED' &&
              row.net !== null
          )
      )
    ) {
      throw new BadRequestException(
        'Only identified unsupported rows with known net cash can be excluded.'
      );
    }
    const accounts = (await this.reader.accounts(userId)).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    const groups = report.groups.map((item) => ({
      key: item.key,
      sourceAccount: item.sourceAccount,
      accountTypes: item.accountTypes,
      currency: item.currency,
      rowCount: item.rows.length,
      observedNet: item.observedNet,
      candidateNet: item.candidateNet,
      destinations: accounts.filter((account) =>
        compatible(account, item.currency)
      ),
      incompatibleDestinations: accounts
        .filter((account) => !compatible(account, item.currency))
        .map((account) => ({
          id: account.id,
          name: account.name,
          currency: account.currency,
          reason:
            account.currency !== item.currency ||
            !['CAD', 'USD'].includes(item.currency)
              ? ('ACCOUNT_CURRENCY_MISMATCH' as const)
              : !account.cash
                ? ('ACCOUNT_CASH_INACTIVE' as const)
                : ('ACCOUNT_CASH_CURRENCY_MISMATCH' as const)
        }))
    }));
    const unassignedLines = report.rows
      .filter((row) => !row.groupKey)
      .map((row) => row.line);
    const result = {
      format: report.format,
      mode: report.mode,
      accountingCoverage: report.accountingCoverage,
      report,
      groups,
      unassignedLines,
      executionAllowed: false as const
    };
    if (!group) return { ...result, selection: null };
    const account = accounts.find(
      (item) => item.id === input.accountId && compatible(item, group.currency)
    );
    const issues: {
      code: QuestradePreviewIssue;
      lines?: number[];
      instrumentKey?: string;
    }[] = [];
    const add = (
      code: QuestradePreviewIssue,
      lines?: number[],
      instrumentKey?: string
    ) => {
      if (lines && !lines.length) return;
      issues.push({
        code,
        ...(lines ? { lines } : {}),
        ...(instrumentKey ? { instrumentKey } : {})
      });
    };
    add('UNASSIGNED_ROWS', unassignedLines);
    if (!input.accountId) add('ACCOUNT_REQUIRED');
    else if (!account) add('ACCOUNT_INCOMPATIBLE');
    if (new Set(group.accountTypes.filter(Boolean)).size > 1)
      add('ACCOUNT_TYPE_CONFLICT');
    if (!input.useOperationDate) add('DATE_POLICY');
    const candidates = group.rows.filter(
      (row) => row.status === 'TRADE_CANDIDATE'
    );
    const omitted = group.rows.filter(
      (row) => row.rowHash && excluded.has(row.rowHash)
    );
    const unresolved = group.rows.filter(
      (row) =>
        row.status !== 'TRADE_CANDIDATE' &&
        !(row.rowHash && excluded.has(row.rowHash))
    );
    for (const [status, code] of [
      ['INVALID', 'INVALID_ROW'],
      ['AMBIGUOUS', 'AMBIGUOUS_ROW'],
      ['UNSUPPORTED', 'UNSUPPORTED_ROW']
    ] as const) {
      add(
        code,
        unresolved.filter((row) => row.status === status).map((row) => row.line)
      );
    }
    if (!candidates.length) add('NO_CANDIDATES');
    const today = new Date().toISOString().slice(0, 10);
    add(
      'FUTURE_OPERATION',
      candidates
        .filter((row) => row.operationDate! > today)
        .map((row) => row.line)
    );
    if (account)
      add(
        'BEFORE_OPENING',
        candidates
          .filter((row) => row.operationDate! < account.cash!.openingDate)
          .map((row) => row.line)
      );
    const choices = Object.fromEntries(
      Object.entries(input.symbols ?? {}).sort(([a], [b]) => a.localeCompare(b))
    );
    const instrumentKeys = new Set(
      candidates.map((row) =>
        questradeInstrumentKey(
          row.sourceValues.Symbol,
          row.canonicalValues.Currency!
        )
      )
    );
    if (Object.keys(choices).some((key) => !instrumentKeys.has(key)))
      throw new BadRequestException('Unknown Questrade instrument choice.');
    let instruments: QuestradeInstrumentResolution[] = [];
    let catalog: CatalogCheck[] = [];
    if (account && candidates.length) {
      instruments = await this.resolver.resolve(candidates, choices);
      const listings = instruments.flatMap((item) => item.candidates);
      const symbols = [...new Set(listings.map((item) => item.symbol))].sort();
      const profiles = symbols.length
        ? await this.reader.profiles(userId, symbols)
        : [];
      const bySymbol = new Map(
        profiles.map((profile) => [profile.symbol, profile])
      );
      catalog = [
        ...new Map(
          listings.map((listing) => [
            listing.key,
            catalogCheck(listing, bySymbol.get(listing.symbol))
          ])
        ).values()
      ].sort((a, b) => a.key.localeCompare(b.key));
      for (const item of instruments) {
        if (item.status !== 'CONFIRMED' || !item.selected)
          add('INSTRUMENT_REQUIRED', undefined, item.key);
        else if (
          catalog.find((entry) => entry.key === item.selected)?.status ===
          'PROFILE_CONFLICT'
        )
          add('PROFILE_CONFLICT', undefined, item.key);
      }
    }
    const selection = {
      groupKey: group.key,
      account: account ?? null,
      useOperationDate: input.useOperationDate === true,
      excluded: [...excluded].sort(),
      instruments,
      catalog,
      issues,
      totals: {
        currency: group.currency,
        observedNet: group.observedNet,
        candidateGross: total(candidates, 'gross'),
        candidateFee: total(candidates, 'fee'),
        candidateNet: total(candidates, 'net'),
        excludedNet: total(omitted, 'net'),
        unresolvedNet: total(unresolved, 'net')
      },
      selectionComplete: issues.length === 0
    };
    // Bind exact report and choices, not a row identity. Q04/Q05 must re-read
    // financial state under locks and issue their own execution digest.
    return {
      ...result,
      selection: {
        ...selection,
        digest: hash([
          'QUESTRADE_SELECTION_PREVIEW_V1',
          userId,
          hash(input.csv),
          input.accountId ?? null,
          choices,
          selection
        ])
      }
    };
  }
}
