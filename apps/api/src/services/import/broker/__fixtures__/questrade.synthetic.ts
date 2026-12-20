import type { QuestradeListingProvider } from '../questrade-instrument-resolver';
import { QUESTRADE_COLUMNS } from '../questrade.adapter';

export const CAD = '11111111-1111-4111-8111-111111111111';
export const USD = '22222222-2222-4222-8222-222222222222';
export const FOREIGN = '33333333-3333-4333-8333-333333333333';
export const OWNER = '44444444-4444-4444-8444-444444444444';
export const OTHER = '55555555-5555-4555-8555-555555555555';
export const REFERENCE_CSV = `${QUESTRADE_COLUMNS.join(',')}
2026-12-01,2026-12-02,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,10,40.00,-400.00,0.00,-400.00,CAD,00000000,Trades,Margin
2026-12-02,2026-12-03,Buy,MSFT,Microsoft Corp,2,410.00,-820.00,-4.95,-824.95,USD,00000000,Trades,Margin
2026-12-03,2026-12-04,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,2,41.00,-82.00,0.00,-82.00,CAD,00000000,Trades,Margin
2026-12-03,2026-12-04,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,3,41.00,-123.00,0.00,-123.00,CAD,00000000,Trades,Margin
2026-12-04,2026-12-07,Sell,XIC,iShares Core S&P/TSX Capped Composite Index ETF,-4,42.00,168.00,0.00,168.00,CAD,00000000,Trades,Margin`;
export const syntheticCsv = (count: number) =>
  [
    QUESTRADE_COLUMNS.join(','),
    ...Array.from(
      { length: count },
      (_, i) =>
        `2026-12-01,2026-12-02,Buy,T${String(i).padStart(3, '0')},Fund ${i},1,10,-10,0,-10,CAD,00000000,Trades,Margin`
    )
  ].join('\n');
export function listingProvider(): QuestradeListingProvider {
  return {
    search: async ({ query }) => ({
      status: 'OK',
      items: [{ symbol: query === 'MSFT' ? 'MSFT' : query + '.TO' }]
    }),
    getListingQuote: async ({ symbol }) => ({
      symbol,
      currency: symbol === 'MSFT' ? 'USD' : 'CAD',
      exchange: symbol === 'MSFT' ? 'NMS' : 'TOR',
      name:
        symbol === 'MSFT'
          ? 'Microsoft Corp'
          : symbol === 'XIC.TO'
            ? 'iShares Core ETF'
            : symbol,
      assetSubClass: symbol === 'MSFT' ? 'STOCK' : 'ETF'
    })
  };
}
