import type { QuestradePreviewResponse } from './interfaces/questrade-preview.interface';

const HASH = /^[a-f0-9]{64}$/;
const DECIMAL = /^-?\d{1,24}(?:\.\d{1,12})?$/;
const COLUMNS = [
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
];
type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const text = (v: unknown, limit = 1000): v is string =>
  typeof v === 'string' && v.length <= limit;
const hash = (v: unknown) => text(v, 64) && HASH.test(v);
const decimal = (v: unknown) => text(v, 64) && DECIMAL.test(v);
const nullable = (v: unknown, check: (v: unknown) => boolean) =>
  v === null || check(v);
const list = (
  v: unknown,
  check: (v: unknown) => boolean,
  max = 5000
): v is unknown[] =>
  Array.isArray(v) && v.length <= max && v.every((item) => check(item));
const keys = (v: Obj, allowed: string[]) =>
  Reflect.ownKeys(v).every(
    (key) => typeof key === 'string' && allowed.includes(key)
  );
const integer = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const day = (v: unknown) => text(v, 10) && /^\d{4}-\d{2}-\d{2}$/.test(v);
const account = (v: unknown) =>
  object(v) &&
  keys(v, ['id', 'name', 'currency']) &&
  text(v.id, 128) &&
  nullable(v.name, text) &&
  nullable(v.currency, (x) => text(x, 3));
function totals(v: unknown): boolean {
  return (
    object(v) &&
    keys(v, [
      'currency',
      'observedNet',
      'candidateGross',
      'candidateFee',
      'candidateNet',
      'excludedNet',
      'unresolvedNet'
    ]) &&
    text(v.currency, 3) &&
    [
      'observedNet',
      'candidateGross',
      'candidateFee',
      'candidateNet',
      'excludedNet',
      'unresolvedNet'
    ].every((key) => nullable(v[key], decimal))
  );
}
function instrument(v: unknown): boolean {
  return (
    object(v) &&
    keys(v, [
      'key',
      'ticker',
      'currency',
      'descriptions',
      'status',
      'reason',
      'selected',
      'candidates',
      'lookupState'
    ]) &&
    hash(v.key) &&
    text(v.ticker, 1000) &&
    text(v.currency, 3) &&
    list(v.descriptions, text) &&
    text(v.status, 64) &&
    text(v.reason, 64) &&
    (v.selected === undefined || hash(v.selected)) &&
    (v.lookupState === undefined ||
      ['NOT_SEARCHED', 'COMPLETE', 'FAILED', 'DEFERRED'].includes(
        String(v.lookupState)
      )) &&
    list(
      v.candidates,
      (c) =>
        object(c) &&
        keys(c, ['key', 'symbol', 'currency', 'exchange', 'name']) &&
        hash(c.key) &&
        text(c.symbol, 32) &&
        text(c.currency, 3) &&
        text(c.exchange, 32) &&
        text(c.name, 512),
      12
    )
  );
}
/** Reject malformed/foreign response shapes before exposing them to templates.
 * No decimal is converted to Number and no financial amount is recomputed. */
export function isQuestradePreviewResponse(
  value: unknown
): value is QuestradePreviewResponse {
  if (!object(value) || !keys(value, ['preview', 'execution', 'resolution']))
    return false;
  const p = value.preview;
  if (
    !object(p) ||
    !keys(p, [
      'format',
      'executionAllowed',
      'groups',
      'report',
      'unassignedLines',
      'selection'
    ]) ||
    p.format !== 'QUESTRADE_ACCOUNT_ACTIVITY' ||
    p.executionAllowed !== false ||
    !list(
      p.groups,
      (g) =>
        object(g) &&
        keys(g, [
          'key',
          'sourceAccount',
          'currency',
          'accountTypes',
          'rowCount',
          'observedNet',
          'destinations',
          'incompatibleDestinations'
        ]) &&
        hash(g.key) &&
        text(g.sourceAccount, 128) &&
        text(g.currency, 3) &&
        list(g.accountTypes, text) &&
        integer(g.rowCount) &&
        nullable(g.observedNet, decimal) &&
        list(g.destinations, account) &&
        (g.incompatibleDestinations === undefined ||
          list(
            g.incompatibleDestinations,
            (a) =>
              object(a) &&
              keys(a, ['id', 'name', 'currency', 'reason']) &&
              account({ id: a.id, name: a.name, currency: a.currency }) &&
              [
                'ACCOUNT_CURRENCY_MISMATCH',
                'ACCOUNT_CASH_INACTIVE',
                'ACCOUNT_CASH_CURRENCY_MISMATCH'
              ].includes(String(a.reason)) &&
              typeof a.reason === 'string'
          ))
    ) ||
    !object(p.report) ||
    !keys(p.report, ['rows']) ||
    !list(
      p.report.rows,
      (row) =>
        object(row) &&
        keys(row, [
          'line',
          'groupKey',
          'rowHash',
          'sourceValues',
          'operationDate',
          'valueDate',
          'kind',
          'status',
          'diagnosticCodes',
          'quantity',
          'price',
          'fee',
          'gross',
          'net'
        ]) &&
        integer(row.line) &&
        nullable(row.groupKey, hash) &&
        nullable(row.rowHash, hash) &&
        object(row.sourceValues) &&
        keys(row.sourceValues, COLUMNS) &&
        COLUMNS.every((key) => text((row.sourceValues as Obj)[key])) &&
        nullable(row.operationDate, day) &&
        nullable(row.valueDate, day) &&
        ['BUY', 'SELL', 'UNSUPPORTED'].includes(String(row.kind)) &&
        ['TRADE_CANDIDATE', 'UNSUPPORTED', 'INVALID', 'AMBIGUOUS'].includes(
          String(row.status)
        ) &&
        list(row.diagnosticCodes, (c) => text(c, 64), 32) &&
        ['quantity', 'price', 'fee', 'gross', 'net'].every((key) =>
          nullable(row[key], decimal)
        )
    ) ||
    !list(p.unassignedLines, integer)
  )
    return false;
  const s = p.selection;
  if (
    s !== null &&
    (!object(s) ||
      !keys(s, [
        'groupKey',
        'account',
        'selectionComplete',
        'issues',
        'instruments',
        'catalog',
        'totals'
      ]) ||
      !hash(s.groupKey) ||
      !(
        s.account === null ||
        (object(s.account) &&
          keys(s.account, ['id']) &&
          text(s.account.id, 128))
      ) ||
      typeof s.selectionComplete !== 'boolean' ||
      !list(
        s.issues,
        (i) =>
          object(i) &&
          keys(i, ['code', 'lines', 'instrumentKey']) &&
          text(i.code, 64) &&
          (i.lines === undefined || list(i.lines, integer)) &&
          (i.instrumentKey === undefined || hash(i.instrumentKey))
      ) ||
      !list(s.instruments, instrument) ||
      !list(
        s.catalog,
        (c) =>
          object(c) &&
          keys(c, ['key', 'status']) &&
          hash(c.key) &&
          ['NEW_PROFILE', 'EXISTING_PROFILE', 'PROFILE_CONFLICT'].includes(
            String(c.status)
          ),
        60000
      ) ||
      !totals(s.totals))
  )
    return false;
  const execution = value.execution;
  if (execution !== undefined) {
    if (
      !object(s) ||
      s.selectionComplete !== true ||
      !object(execution) ||
      !keys(execution, [
        'executionAllowed',
        'reconciliation',
        'projection',
        'digest'
      ]) ||
      execution.executionAllowed !== false ||
      (execution.digest !== undefined && !hash(execution.digest))
    )
      return false;
    const rc = execution.reconciliation;
    if (
      !object(rc) ||
      !keys(rc, ['currency', 'blocked', 'results', 'totals']) ||
      !text(rc.currency, 3) ||
      typeof rc.blocked !== 'boolean' ||
      !list(
        rc.results,
        (v) =>
          object(v) &&
          keys(v, ['sourceLine', 'status', 'net']) &&
          integer(v.sourceLine) &&
          text(v.status, 64) &&
          decimal(v.net)
      ) ||
      !object(rc.totals) ||
      !keys(rc.totals, [
        'candidateNet',
        'newNet',
        'duplicateNet',
        'conflictNet'
      ]) ||
      !['candidateNet', 'newNet', 'duplicateNet', 'conflictNet'].every((key) =>
        decimal((rc.totals as Obj)[key])
      )
    )
      return false;
    const projection = execution.projection;
    if (!(
      projection === null ||
      (object(projection) &&
        keys(projection, [
          'finalBalance',
          'minimumBalance',
          'requiresNegativeBalanceConfirmation'
        ]) &&
        decimal(projection.finalBalance) &&
        decimal(projection.minimumBalance) &&
        typeof projection.requiresNegativeBalanceConfirmation === 'boolean')
    ))
      return false;
  }
  if (value.resolution !== undefined) {
    const v = value.resolution;
    if (
      !object(s) ||
      s.account === null ||
      !object(v) ||
      !keys(v, ['token', 'total', 'completed', 'pending', 'retryable']) ||
      !text(v.token, 36) ||
      !/^[a-f0-9-]{36}$/.test(v.token) ||
      !['total', 'completed', 'pending', 'retryable'].every((key) =>
        integer(v[key])
      ) ||
      (v.total as number) > 5000 ||
      ['completed', 'pending', 'retryable'].some(
        (key) => (v[key] as number) > (v.total as number)
      ) ||
      (v.completed as number) + (v.pending as number) > (v.total as number) ||
      (v.retryable as number) <
        (v.total as number) - (v.completed as number) - (v.pending as number) ||
      (v.retryable as number) > (v.total as number) - (v.completed as number)
    )
      return false;
  }
  return true;
}
