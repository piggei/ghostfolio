/** Entirely synthetic trades/account/IDs. HEADER/DATA layout follows the CC0
 * wrench7/broker-export-formats example; no public account or history is copied. */
export const ibkrTrade = {
  ClientAccountID: 'SYNTHETIC-ACCOUNT',
  AssetClass: 'STK',
  SubCategory: 'COMMON',
  Symbol: 'AAPL',
  Description: 'Synthetic trade',
  Conid: '10001',
  ISIN: 'US0378331005',
  ListingExchange: 'NASDAQ',
  CurrencyPrimary: 'USD',
  TradeDate: '20260105',
  DateTime: '20260105;103000',
  SettleDateTarget: '20260106',
  TransactionType: 'ExchTrade',
  Quantity: '2',
  TradePrice: '10',
  IBCommission: '-1',
  IBCommissionCurrency: 'USD',
  Taxes: '0',
  Proceeds: '-20',
  NetCash: '-21',
  'Buy/Sell': 'BUY',
  OpenCloseIndicator: 'O',
  'Notes/Codes': '',
  TransactionID: 'SYNTHETIC-TRADE-1',
  IBOrderID: 'SYNTHETIC-ORDER',
  LevelOfDetail: 'EXECUTION',
  Multiplier: '1'
};
export function ibkrCsv(
  changes: Record<string, string> = {},
  options: { omit?: string[]; reverse?: boolean; extra?: string } = {}
) {
  const trade = { ...ibkrTrade, ...changes };
  const fields = Object.keys(trade).filter(
    (key) => !options.omit?.includes(key)
  );
  if (options.reverse) fields.reverse();
  const quote = (value: string) => '"' + value.replace(/"/g, '""') + '"';
  return [
    'HEADER,ACCT,AccountID,Currency',
    'DATA,ACCT,SYNTHETIC-ACCOUNT,USD',
    ['HEADER', 'TRNT', ...fields].map(quote).join(','),
    ['DATA', 'TRNT', ...fields.map((key) => trade[key])].map(quote).join(','),
    'HEADER,STFU,Currency,Date,ActivityCode,Amount,TransactionID',
    'HEADER,CRTT,Currency,StartingCash,EndingCash',
    options.extra || ''
  ].join('\n');
}
