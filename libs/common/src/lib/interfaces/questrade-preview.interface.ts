/** Public, read-only view contract. Never send internal reconciliation snapshots. */
export interface QuestradePreviewRequest {
  csv: string;
  groupKey?: string;
  accountId?: string;
  symbols?: Record<string, string>;
  excluded?: string[];
  useOperationDate?: boolean;
  resolution?: { token?: string; action?: 'NEXT' | 'RETRY' };
}
export interface QuestradeView {
  format: 'QUESTRADE_ACCOUNT_ACTIVITY';
  executionAllowed: false;
  groups: {
    key: string;
    sourceAccount: string;
    currency: string;
    accountTypes: string[];
    rowCount: number;
    observedNet: string | null;
    destinations: {
      id: string;
      name: string | null;
      currency: string | null;
    }[];
    incompatibleDestinations?: {
      id: string;
      name: string | null;
      currency: string | null;
      reason:
        | 'ACCOUNT_CURRENCY_MISMATCH'
        | 'ACCOUNT_CASH_INACTIVE'
        | 'ACCOUNT_CASH_CURRENCY_MISMATCH';
    }[];
  }[];
  report: {
    rows: {
      line: number;
      groupKey: string | null;
      rowHash: string | null;
      sourceValues: Record<string, string>;
      operationDate: string | null;
      valueDate: string | null;
      kind: 'BUY' | 'SELL' | 'UNSUPPORTED';
      status: 'TRADE_CANDIDATE' | 'UNSUPPORTED' | 'INVALID' | 'AMBIGUOUS';
      diagnosticCodes: string[];
      quantity: string | null;
      price: string | null;
      fee: string | null;
      gross: string | null;
      net: string | null;
    }[];
  };
  unassignedLines: number[];
  selection: null | {
    groupKey: string;
    account: { id: string } | null;
    selectionComplete: boolean;
    issues: { code: string; lines?: number[]; instrumentKey?: string }[];
    instruments: {
      key: string;
      ticker: string;
      currency: string;
      descriptions: string[];
      status: string;
      reason: string;
      selected?: string;
      lookupState?: 'NOT_SEARCHED' | 'COMPLETE' | 'FAILED' | 'DEFERRED';
      candidates: {
        key: string;
        symbol: string;
        currency: string;
        exchange: string;
        name: string;
      }[];
    }[];
    catalog: { key: string; status: string }[];
    totals: {
      currency: string;
      observedNet: string | null;
      candidateGross: string | null;
      candidateFee: string | null;
      candidateNet: string | null;
      excludedNet: string | null;
      unresolvedNet: string | null;
    };
  };
}
/** Optional server-produced execution preview; never an execution capability. */
export interface QuestradeExecutionView {
  digest?: string;
  executionAllowed: false;
  reconciliation: {
    currency: string;
    blocked: boolean;
    results: { sourceLine: number; status: string; net: string }[];
    totals: {
      candidateNet: string;
      newNet: string;
      duplicateNet: string;
      conflictNet: string;
    };
  };
  projection: null | {
    finalBalance: string;
    minimumBalance: string;
    requiresNegativeBalanceConfirmation: boolean;
  };
}
export interface QuestradeResolutionProgress {
  token: string;
  total: number;
  completed: number;
  pending: number;
  retryable: number;
}
export interface QuestradePreviewResponse {
  receipt?: { imported: number };
  preview: QuestradeView;
  execution?: QuestradeExecutionView;
  resolution?: QuestradeResolutionProgress;
}
export type QuestradePreviewTransport = (
  request: QuestradePreviewRequest
) => Promise<QuestradePreviewResponse>;
