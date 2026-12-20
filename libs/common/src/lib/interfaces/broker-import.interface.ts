import { BrokerReportPreview } from './broker-report.interface';

export type BrokerImportFormat = 'DIRECTA' | 'IBKR_ACTIVITY_FLEX';

export interface BrokerSourceRow {
  line: number;
  protocol: string;
  identitySource: 'PROTOCOL' | 'ORDER_REFERENCE';
  orderIdentity: string;
  orderReference: string;
  operationDate: string;
  valueDate: string;
  sourceType: string;
  attachment: 'NONE' | 'TRADE' | 'SALE' | 'DIVIDEND';
  kind:
    | 'BUY'
    | 'SELL'
    | 'DIVIDEND'
    | 'FEE'
    | 'TAX'
    | 'DEPOSIT'
    | 'WITHDRAWAL'
    | 'EXPENSE'
    | 'UNSUPPORTED';
  isin: string;
  ticker: string;
  quantity: string;
  amount: string;
  originalAmount: string;
  currency: string;
}
export interface BrokerImportInput {
  format: BrokerImportFormat;
  accountId: string;
  csv: string;
  symbols?: Record<string, string>;
  links?: Record<string, string>;
  useOperationDate: boolean;
  confirmNegativeBalance?: boolean;
  digest?: string;
  excluded?: string[];
}
export interface BrokerImportPreview {
  report?: BrokerReportPreview;
  format: BrokerImportFormat;
  digest: string;
  restored?: boolean;
  rowsRead: number;
  counts: Record<string, number>;
  duplicates: number;
  operations: {
    id: string;
    lines: number[];
    date: string;
    valueDates: string[];
    kind: string;
    status?: 'IMPORTABLE' | 'BLOCKED' | 'EXCLUDED';
    isin: string;
    symbol?: string;
    quantity: string;
    gross: string;
    fee: string;
    tax: string;
    net: string;
  }[];
  rows: (BrokerSourceRow & {
    status: 'NEW' | 'DUPLICATE' | 'ERROR' | 'EXCLUDED';
    diagnosticCode?: BrokerDiagnosticCode;
    message?: string;
  })[];
  instruments: BrokerInstrumentResolution[];
  costAssociations?: BrokerCostAssociation[];
  diagnostics?: BrokerDiagnostic[];
  summary?: {
    recognized: number;
    importable: number;
    blocked: number;
    excluded: number;
    automatic: number;
    confirmed: number;
    needsConfirmation: number;
    unresolvable: number;
  };
  reconciliation: {
    currency: string;
    source: string;
    imported: string;
    duplicates: string;
    unresolved: string;
    excluded?: string;
  }[];
  errors: string[];
  warnings: string[];
  finalBalance?: string;
  minimumBalance?: string;
}
/** Exported audit references, scoped to their containing account. No raw bank file. */
export interface BrokerImportProvenance {
  key: string;
  fingerprint: string;
  orderId?: string | null;
  cashReference: string;
  details: {
    operationDate: string;
    valueDate: string;
    currency: string;
    sourceType: string;
    amount: string;
    originalAmount: string;
    outputFingerprint: string;
    identitySource: 'PROTOCOL' | 'ORDER_REFERENCE' | 'ROW_HASH';
    netAmount?: string;
    commission?: string;
    sourceTimestamp?: string;
    settlementTimestamp?: string;
    orderIdentity: string;
  };
}

export function ghostfolioBackupFormat(
  input: unknown
): 'GHOSTFOLIO' | 'GHOSTFOLIO_NG' | 'LEGACY_NG' | 'UNKNOWN' {
  if (!input || typeof input !== 'object') return 'UNKNOWN';
  const data = input as {
    activities?: unknown;
    accounts?: {
      cashManagement?: {
        version?: number;
        events?: unknown;
        openingBalance?: { date?: unknown; balance?: unknown };
      };
    }[];
    meta?: { distribution?: unknown; formatVersion?: unknown };
  };
  if (
    !Array.isArray(data.activities) ||
    (data.accounts !== undefined && !Array.isArray(data.accounts))
  )
    return 'UNKNOWN';
  if (data.meta?.distribution === 'GHOSTFOLIO_NG')
    return data.meta.formatVersion === 1 ? 'GHOSTFOLIO_NG' : 'UNKNOWN';
  if (
    data.accounts?.some(
      (a) =>
        a.cashManagement &&
        [1, 2].includes(a.cashManagement.version ?? 0) &&
        Array.isArray(a.cashManagement.events) &&
        typeof a.cashManagement.openingBalance?.balance === 'string' &&
        typeof a.cashManagement.openingBalance?.date === 'string'
    )
  )
    return 'LEGACY_NG';
  return 'GHOSTFOLIO';
}

export type BrokerResolutionStatus =
  'AUTOMATIC' | 'CONFIRMATION_REQUIRED' | 'CONFIRMED' | 'UNRESOLVED';
export type BrokerDiagnosticCode =
  | 'CASH_REQUIRED'
  | 'DATE_POLICY'
  | 'CURRENCY'
  | 'INVALID_SOURCE'
  | 'COST_ASSOCIATION'
  | 'CHANGED_IMPORT'
  | 'EXISTING_RECORD'
  | 'INSTRUMENT_UNRESOLVED'
  | 'INSTRUMENT_CHOICE'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROFILE_CONFLICT'
  | 'HISTORY_CONFLICT'
  | 'RECONCILIATION'
  | 'SOURCE_DATES'
  | 'SOURCE_ORDER'
  | 'DIVIDEND_QUANTITY'
  | 'VALUATION_CURRENCY'
  | 'EXCLUSIONS';
export interface BrokerDiagnostic {
  code: BrokerDiagnosticCode;
  severity: 'ERROR' | 'WARNING';
  lines?: number[];
  isin?: string;
}
export interface BrokerListingCandidate {
  key: string;
  id?: string;
  isin: string;
  symbol: string;
  dataSource: 'YAHOO';
  name: string;
  exchange: string;
  currency: string;
  sources: string[];
  assetClass?: import('@ghostfolio/prisma/enums').AssetClass | null;
  assetSubClass?: import('@ghostfolio/prisma/enums').AssetSubClass | null;
}
export interface BrokerInstrumentResolution {
  isin: string;
  name: string;
  status: BrokerResolutionStatus;
  reason:
    | 'UNIQUE'
    | 'MULTIPLE_LISTINGS'
    | 'MARKET_CONFIRMATION'
    | 'NO_EVIDENCE'
    | 'PROVIDER_UNAVAILABLE'
    | 'INVALID_ISIN'
    | 'PROFILE_CONFLICT';
  affectedOperations: number;
  candidates: BrokerListingCandidate[];
  selected?: string;
}
export interface BrokerCostAssociation {
  sourceId: string;
  line: number;
  kind: 'FEE' | 'TAX';
  status: BrokerResolutionStatus;
  targetId?: string;
  candidates: {
    id: string;
    line: number;
    isin: string;
    kind: string;
    date: string;
    gross: string;
  }[];
}
