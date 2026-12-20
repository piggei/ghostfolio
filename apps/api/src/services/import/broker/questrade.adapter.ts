import { BadRequestException } from '@nestjs/common';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';
import { parse } from 'papaparse';

import type { BrokerReportAdapter } from './broker-adapter';

export const QUESTRADE_COLUMNS = [
  'Transaction Date',
  'Settlement Date',
  'Action',
  'Symbol',
  'Description',
  'Quantity',
  'Price',
  'Gross Amount',
  'Commission',
  'Net Amount',
  'Currency',
  'Account #',
  'Activity Type',
  'Account Type'
] as const;

type Column = (typeof QUESTRADE_COLUMNS)[number];
type SourceValues = Record<Column, string>;
type CanonicalValues = Record<Column, string | null>;
export type QuestradeDiagnostic =
  | 'DATE'
  | 'NUMBER'
  | 'ACCOUNT'
  | 'CURRENCY'
  | 'INSTRUMENT'
  | 'AMOUNTS'
  | 'UNSUPPORTED'
  | 'AMBIGUOUS_IDENTITY';

export interface QuestradeSourceRow {
  line: number;
  sourceValues: SourceValues;
  canonicalValues: CanonicalValues;
  rowHash: string | null;
  groupKey: string | null;
  operationDate: string | null;
  valueDate: string | null;
  kind: 'BUY' | 'SELL' | 'UNSUPPORTED';
  status: 'TRADE_CANDIDATE' | 'UNSUPPORTED' | 'INVALID' | 'AMBIGUOUS';
  diagnosticCodes: QuestradeDiagnostic[];
  quantity: string | null;
  price: string | null;
  gross: string | null;
  commission: string | null;
  fee: string | null;
  net: string | null;
}

export interface QuestradeGroup {
  key: string;
  sourceAccount: string;
  accountTypes: string[];
  currency: string;
  rows: QuestradeSourceRow[];
  observedNet: string | null;
  candidateNet: string;
}

export interface QuestradeReport {
  format: 'QUESTRADE_ACCOUNT_ACTIVITY';
  mode: 'PREVIEW_ONLY';
  accountingCoverage: 'UNVERIFIED';
  rows: QuestradeSourceRow[];
  groups: QuestradeGroup[];
  counts: Record<QuestradeSourceRow['status'], number>;
}

const MAX_BYTES = 2_000_000;
const MAX_ROWS = 5000;
const MAX_CELL_LENGTH = 1000;
const DECIMAL_COLUMNS = [
  'Quantity',
  'Price',
  'Gross Amount',
  'Commission',
  'Net Amount'
] as const;

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function decimal(value: string): string | null {
  if (!value) return null;
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) {
    throw new Error('Invalid decimal');
  }
  const number = new Big(value.replace(/^\+/, ''));
  if (number.abs().gte('1e20') || !number.eq(number.round(12, Big.roundDown))) {
    throw new Error('Unsupported decimal precision');
  }
  return number.eq(0) ? '0' : number.toFixed();
}

/** Preserve source civil time without inventing a timezone or midnight. */
function dateTime(value: string): string | null {
  if (!value) return null;
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}):(\d{2})(?:\s+([AP]M))?)?$/i.exec(
      value
    );
  if (!match) throw new Error('Invalid date');
  const [, date, hours, minutes, seconds, period] = match;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    date < '1900-01-01' ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new Error('Invalid date');
  }
  if (hours === undefined) return date;
  let hour = Number(hours);
  if (
    Number(minutes) > 59 ||
    Number(seconds) > 59 ||
    (period ? hour < 1 || hour > 12 : hour > 23)
  ) {
    throw new Error('Invalid time');
  }
  if (period) hour = (hour % 12) + (period.toUpperCase() === 'PM' ? 12 : 0);
  return `${date}T${String(hour).padStart(2, '0')}:${minutes}:${seconds}`;
}

function cents(value: string): boolean {
  const number = new Big(value);
  return number.eq(number.round(2, Big.roundHalfUp));
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function validHeader(cells: string[]): boolean {
  const header = cells.map(normalizeText);
  return (
    header.length === QUESTRADE_COLUMNS.length &&
    new Set(header).size === header.length &&
    QUESTRADE_COLUMNS.every((column) => header.includes(column))
  );
}

function normalizeRow(
  sourceValues: SourceValues,
  line: number
): QuestradeSourceRow {
  const canonicalValues: CanonicalValues = { ...sourceValues };
  const diagnosticCodes: QuestradeDiagnostic[] = [];
  const add = (code: QuestradeDiagnostic) => {
    if (!diagnosticCodes.includes(code)) diagnosticCodes.push(code);
  };
  let canonicalValid = true;
  for (const column of ['Transaction Date', 'Settlement Date'] as const) {
    try {
      canonicalValues[column] = dateTime(sourceValues[column]);
    } catch {
      canonicalValues[column] = null;
      canonicalValid = false;
      add('DATE');
    }
  }
  for (const column of DECIMAL_COLUMNS) {
    try {
      canonicalValues[column] = decimal(sourceValues[column]);
    } catch {
      canonicalValues[column] = null;
      canonicalValid = false;
      add('NUMBER');
    }
  }
  const account = sourceValues['Account #'];
  const currency = sourceValues.Currency.toUpperCase();
  canonicalValues.Currency = currency;
  if (!account || account.length > 128) {
    canonicalValid = false;
    add('ACCOUNT');
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    canonicalValid = false;
    add('CURRENCY');
  }
  const operationDate =
    canonicalValues['Transaction Date']?.slice(0, 10) ?? null;
  const valueDate = canonicalValues['Settlement Date']?.slice(0, 10) ?? null;
  if (!operationDate) {
    canonicalValid = false;
    add('DATE');
  }
  const quantity = canonicalValues.Quantity;
  const price = canonicalValues.Price;
  const gross = canonicalValues['Gross Amount'];
  const commission = canonicalValues.Commission;
  const net = canonicalValues['Net Amount'];
  const kind =
    sourceValues['Activity Type'] === 'Trades'
      ? sourceValues.Action === 'Buy'
        ? 'BUY'
        : sourceValues.Action === 'Sell'
          ? 'SELL'
          : 'UNSUPPORTED'
      : 'UNSUPPORTED';
  if (net === null) add('NUMBER');
  if (kind === 'UNSUPPORTED') {
    add('UNSUPPORTED');
  } else {
    if (!valueDate || (operationDate && valueDate < operationDate)) add('DATE');
    if (!['CAD', 'USD'].includes(currency)) add('CURRENCY');
    if (!sourceValues.Symbol || !sourceValues.Description) add('INSTRUMENT');
    if (
      quantity === null ||
      price === null ||
      gross === null ||
      commission === null ||
      net === null
    ) {
      add('NUMBER');
    } else {
      const units = new Big(quantity);
      const principal = new Big(gross);
      if (
        (kind === 'BUY' ? !units.gt(0) : !units.lt(0)) ||
        !new Big(price).gt(0) ||
        (kind === 'BUY' ? !principal.lt(0) : !principal.gt(0)) ||
        new Big(commission).gt(0) ||
        ![gross, commission, net].every(cents) ||
        !units.neg().mul(price).round(2, Big.roundHalfUp).eq(principal) ||
        !principal.plus(commission).eq(net)
      ) {
        add('AMOUNTS');
      }
    }
  }
  const rowHash = canonicalValid
    ? hash([
        'QUESTRADE_ROW_V1',
        ...QUESTRADE_COLUMNS.map((column) => canonicalValues[column])
      ])
    : null;
  const groupKey =
    account && account.length <= 128 && /^[A-Z]{3}$/.test(currency)
      ? hash(['QUESTRADE_GROUP_V1', account, currency])
      : null;
  const status = diagnosticCodes.some((code) => code !== 'UNSUPPORTED')
    ? 'INVALID'
    : kind === 'UNSUPPORTED'
      ? 'UNSUPPORTED'
      : 'TRADE_CANDIDATE';
  return {
    line,
    sourceValues,
    canonicalValues,
    rowHash,
    groupKey,
    operationDate,
    valueDate,
    kind,
    status,
    diagnosticCodes,
    quantity: quantity === null ? null : new Big(quantity).abs().toFixed(),
    price,
    gross,
    commission,
    fee:
      commission === null || new Big(commission).gt(0)
        ? null
        : new Big(commission).abs().toFixed(),
    net
  };
}

/** Independent, read-only parser. No asset identity or accounting qualification. */
export class QuestradeAdapter implements BrokerReportAdapter<QuestradeReport> {
  readonly format = 'QUESTRADE_ACCOUNT_ACTIVITY' as const;

  recognizes(csv: string): boolean {
    if (
      typeof csv !== 'string' ||
      Buffer.byteLength(csv, 'utf8') > MAX_BYTES ||
      csv.includes('\uFFFD') ||
      csv.includes('\0')
    )
      return false;
    const result = parse<string[]>(csv.replace(/^\uFEFF/, ''), {
      delimiter: ',',
      preview: 1,
      dynamicTyping: false
    });
    return (
      !result.errors.length && !!result.data[0] && validHeader(result.data[0])
    );
  }

  parse(csv: string): QuestradeReport {
    if (
      typeof csv !== 'string' ||
      Buffer.byteLength(csv, 'utf8') > MAX_BYTES ||
      csv.includes('\uFFFD') ||
      csv.includes('\0')
    )
      throw new BadRequestException('Use a UTF-8 CSV under 2 MB.');
    const input = csv.replace(/^\uFEFF/, '');
    const rows: QuestradeSourceRow[] = [];
    let header: string[] | undefined;
    let cursor = 0;
    let line = 1;
    parse<string[]>(input, {
      delimiter: ',',
      dynamicTyping: false,
      skipEmptyLines: false,
      step: (result) => {
        const sourceLine = line;
        line += (
          input.slice(cursor, result.meta.cursor).match(/\r\n|\r|\n/g) ?? []
        ).length;
        cursor = result.meta.cursor;
        if (result.errors.length)
          throw new BadRequestException(
            `Invalid Questrade CSV at line ${sourceLine}.`
          );
        const cells = result.data;
        if (!header) {
          if (!validHeader(cells))
            throw new BadRequestException('Unsupported Questrade columns.');
          header = cells.map(normalizeText);
          return;
        }
        if (cells.length === 1 && !cells[0].trim()) return;
        if (
          cells.length !== header.length ||
          cells.some((cell) => cell.length > MAX_CELL_LENGTH)
        )
          throw new BadRequestException(
            `Invalid Questrade row at line ${sourceLine}.`
          );
        if (rows.length >= MAX_ROWS)
          throw new BadRequestException('Import between 1 and 5000 rows.');
        const source = Object.fromEntries(
          header.map((column, index) => [column, normalizeText(cells[index])])
        ) as SourceValues;
        rows.push(normalizeRow(source, sourceLine));
      }
    });
    if (!header || !rows.length)
      throw new BadRequestException('Import between 1 and 5000 rows.');

    const identities = new Map<string, QuestradeSourceRow[]>();
    for (const row of rows) {
      if (!row.rowHash) continue;
      const matches = identities.get(row.rowHash) ?? [];
      matches.push(row);
      identities.set(row.rowHash, matches);
    }
    for (const matches of identities.values()) {
      if (matches.length < 2) continue;
      for (const row of matches) {
        row.diagnosticCodes.push('AMBIGUOUS_IDENTITY');
        if (row.status !== 'INVALID') row.status = 'AMBIGUOUS';
      }
    }

    const grouped = new Map<string, QuestradeGroup>();
    for (const row of rows) {
      if (!row.groupKey) continue;
      let group = grouped.get(row.groupKey);
      if (!group) {
        group = {
          key: row.groupKey,
          sourceAccount: row.sourceValues['Account #'],
          currency: row.canonicalValues.Currency!,
          accountTypes: [],
          rows: [],
          observedNet: '0',
          candidateNet: '0'
        };
        grouped.set(row.groupKey, group);
      }
      group.rows.push(row);
      if (!group.accountTypes.includes(row.sourceValues['Account Type']))
        group.accountTypes.push(row.sourceValues['Account Type']);
      group.observedNet =
        group.observedNet === null || row.net === null
          ? null
          : new Big(group.observedNet).plus(row.net).toFixed();
      if (row.status === 'TRADE_CANDIDATE' && row.net !== null) {
        group.candidateNet = new Big(group.candidateNet)
          .plus(row.net)
          .toFixed();
      }
    }
    const counts: QuestradeReport['counts'] = {
      TRADE_CANDIDATE: 0,
      UNSUPPORTED: 0,
      INVALID: 0,
      AMBIGUOUS: 0
    };
    for (const row of rows) counts[row.status]++;
    return {
      format: this.format,
      mode: 'PREVIEW_ONLY',
      accountingCoverage: 'UNVERIFIED',
      rows,
      groups: [...grouped.values()].sort((a, b) => a.key.localeCompare(b.key)),
      counts
    };
  }
}
