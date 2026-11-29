import { BrokerSourceRow } from '@ghostfolio/common/interfaces/broker-import.interface';

export interface BrokerAdapter {
  readonly format: 'DIRECTA';
  incomeGroup?(row: BrokerSourceRow): string | undefined;
  recognizes(csv: string): boolean;
  parse(csv: string): {
    sourceAccount: string;
    rows: BrokerSourceRow[];
    ordering?: 'ASCENDING' | 'DESCENDING' | 'UNSPECIFIED';
  };
}

/** Read-only report adapters need not satisfy the legacy cash-row contract. */
export interface BrokerReportAdapter<TReport> {
  readonly format: string;
  recognizes(csv: string): boolean;
  parse(csv: string): TReport;
}
