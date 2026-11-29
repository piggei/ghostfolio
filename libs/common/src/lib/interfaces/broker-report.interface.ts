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
  | 'AMOUNTS';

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
