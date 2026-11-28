import { BrokerSourceRow } from '@ghostfolio/common/interfaces/broker-import.interface';

export interface BrokerAdapter {
  readonly format: 'DIRECTA';
  recognizes(csv: string): boolean;
  parse(csv: string): { sourceAccount: string; rows: BrokerSourceRow[] };
}
