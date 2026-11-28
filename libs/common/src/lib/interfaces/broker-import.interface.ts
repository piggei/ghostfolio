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
  format: 'DIRECTA';
  accountId: string;
  csv: string;
  symbols?: Record<string, string>;
  links?: Record<string, string>;
  useOperationDate: boolean;
  confirmNegativeBalance?: boolean;
  digest?: string;
}
export interface BrokerImportPreview {
  format: 'DIRECTA';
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
    isin: string;
    symbol?: string;
    quantity: string;
    gross: string;
    fee: string;
    tax: string;
    net: string;
  }[];
  rows: (BrokerSourceRow & {
    status: 'NEW' | 'DUPLICATE' | 'ERROR';
    message?: string;
  })[];
  instruments: {
    isin: string;
    candidates: { symbol: string; name: string }[];
  }[];
  reconciliation: {
    currency: string;
    source: string;
    imported: string;
    duplicates: string;
    unresolved: string;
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
    identitySource: 'PROTOCOL' | 'ORDER_REFERENCE';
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
