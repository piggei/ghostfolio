import { BrokerListingCandidate } from './broker-import.interface';

export type BrokerReportDiagnosticCode =
  | 'STRUCTURE'
  | 'CONFIGURATION'
  | 'MISSING_IDENTITY'
  | 'MISSING_FIELDS'
  | 'MISSING_SECTIONS'
  | 'COVERAGE'
  | 'DATE'
  | 'NUMBER'
  | 'CURRENCY'
  | 'UNSUPPORTED'
  | 'LIFECYCLE'
  | 'POSITION'
  | 'DUPLICATE_ID'
  | 'INSTRUMENT'
  | 'PROVIDER'
  | 'IDENTIFIER'
  | 'AMOUNTS'
  | 'COUNTERPART_MISSING'
  | 'COUNTERPART_AMBIGUOUS'
  | 'CASH_DIFFERENCE'
  | 'CASH_DATES'
  | 'IDENTITY_LIMIT';

export interface BrokerReportDiagnostic {
  code: BrokerReportDiagnosticCode;
  severity: 'ERROR' | 'WARNING';
  section: string | null;
  fields: string[];
  lines: number[];
}

/** An absent value is never a zero. Origin is independent of validation status. */
export interface BrokerReportAmount {
  value: string | null;
  origin: 'SOURCE' | 'DERIVED' | 'UNKNOWN';
}

export interface BrokerReportOperation {
  broker: 'IBKR';
  sourceFormat: 'IBKR_ACTIVITY_FLEX';
  section: string;
  line: number;
  sourceAccount: string | null;
  transactionId: string | null;
  tradeId?: string | null;
  figi?: string | null;
  executionExchange?: string | null;
  taxCurrency?: string | null;
  instrumentEvidence?: { section: string; line: number }[];
  orderId: string | null;
  instrumentType: string | null;
  isin: string | null;
  conid: string | null;
  cusip: string | null;
  symbol: string | null;
  description: string | null;
  exchange: string | null;
  accountCurrency: string | null;
  instrumentCurrency: string | null;
  tradeCurrency: string | null;
  commissionCurrency: string | null;
  cashCurrency: string | null;
  operationDate: string | null;
  sourceTimestamp: string | null;
  settlementDate: string | null;
  settlementDateType: 'TARGET' | 'ACTUAL' | null;
  quantity: string | null;
  signedQuantity: string | null;
  price: string | null;
  commission: string | null;
  tax: string | null;
  gross: BrokerReportAmount;
  net: BrokerReportAmount;
  kind: 'BUY' | 'SELL' | 'UNSUPPORTED';
  status: 'SUPPORTED' | 'UNSUPPORTED' | 'INVALID';
  diagnosticCodes: BrokerReportDiagnosticCode[];
  sourceValues: Record<string, string>;
  identity: {
    status: 'VERIFIED' | 'MULTIPLE' | 'INSUFFICIENT' | 'UNSUPPORTED';
    candidates: BrokerListingCandidate[];
    selected: string | null;
  };
}

export interface BrokerReportPreview {
  broker: 'IBKR';
  format: 'IBKR_ACTIVITY_FLEX';
  profile: 'NG_IBKR_ACTIVITY_FLEX_V1';
  mode: 'PREVIEW_ONLY';
  compatibility: 'COMPATIBLE' | 'PARTIAL' | 'INCOMPATIBLE';
  /** Section presence never establishes a complete account history. */
  accountingCoverage: 'UNVERIFIED';
  sourceAccounts: string[];
  accountCurrencies: string[];
  sections: { code: string; fields: string[]; rows: number }[];
  capabilities?: BrokerReportCapability[];
  evidence?: BrokerReportEvidence[];
  cashLinks?: BrokerReportCashLink[];
  cashBalances?: BrokerReportCashBalance[];
  missingSections: string[];
  operations: BrokerReportOperation[];
  diagnostics: BrokerReportDiagnostic[];
  counts: {
    parsed: number;
    supported: number;
    unsupported: number;
    invalid: number;
  };
}

export type BrokerCapabilityName =
  | 'TRADES'
  | 'INSTRUMENT_IDENTITY'
  | 'CASH_TRANSACTIONS'
  | 'CASH_RECONCILIATION'
  | 'CORPORATE_ACTIONS';
export type BrokerCapabilityStatus =
  'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID';
export interface BrokerReportCapability {
  name: BrokerCapabilityName;
  status: BrokerCapabilityStatus;
  sections: string[];
  missingFields: string[];
  lines: number[];
}
export interface BrokerReportEvidence {
  section: string;
  line: number;
  role: 'CASH_EFFECT' | 'RECONCILIATION_EVIDENCE' | 'INFORMATIONAL';
  sourceAccount: string | null;
  transactionId: string | null;
  tradeId: string | null;
  currency: string | null;
  amount: string | null;
  balance: string | null;
  date: string | null;
  settlementDate: string | null;
  activityCode: string | null;
  relatedOperationLine: number | null;
  relatedEvidenceLine?: number | null;
  sourceValues: Record<string, string>;
}
export interface BrokerReportCashLink {
  operationLine: number;
  counterpartLines: number[];
  status:
    | 'MATCHED'
    | 'MISSING'
    | 'AMBIGUOUS'
    | 'CURRENCY_CONFLICT'
    | 'AMOUNT_DIFFERENCE'
    | 'UNKNOWN';
  currency: string | null;
  activityNet: string | null;
  cashNet: string | null;
  difference: string | null;
}
export interface BrokerReportCashBalance {
  sourceAccount: string | null;
  currency: string | null;
  line: number;
  fromDate: string | null;
  toDate: string | null;
  startingCash: string | null;
  endingCash: string | null;
  ledgerAmount: string | null;
  difference: string | null;
  status: 'MATCHED' | 'UNKNOWN' | 'AMOUNT_DIFFERENCE' | 'AMBIGUOUS';
}
