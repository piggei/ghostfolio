import { createHash } from 'node:crypto';

export const brokerHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function brokerOutputFingerprint(
  order:
    | {
        date: Date;
        type: string;
        quantity: number;
        unitPrice: number;
        fee: number;
        tax: number;
        currency: string | null;
        SymbolProfile: { symbol: string; dataSource: string };
      }
    | null
    | undefined,
  event: {
    date: Date;
    value: { toString(): string };
    fee: { toString(): string };
    orderId?: string | null;
    economicClassification?: string | null;
  }
) {
  return brokerHash({
    order: order
      ? {
          date: order.date.toISOString(),
          type: order.type,
          quantity: order.quantity,
          unitPrice: order.unitPrice,
          fee: order.fee,
          tax: order.tax ?? 0,
          currency: order.currency,
          symbol: order.SymbolProfile.symbol,
          dataSource: order.SymbolProfile.dataSource
        }
      : null,
    event: {
      date: event.date.toISOString(),
      amount: event.value.toString(),
      fee: event.fee.toString(),
      linked: !!event.orderId,
      classification: event.economicClassification ?? null
    }
  });
}
