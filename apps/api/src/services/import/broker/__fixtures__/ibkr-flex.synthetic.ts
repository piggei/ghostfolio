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

/** Profile v1 positive: official labels, observed HEADER-first serialization.
 * META is a synthetic code, detected only by the financial-instrument schema;
 * it is not claimed to be an officially verified IBKR section code. */
export function ibkrProfile() {
  return ibkrCsv(
    { TradeID: 'SYNTHETIC-LINK-1' },
    {
      omit: ['ISIN', 'ListingExchange'],
      extra: [
        'HEADER,META,AssetClass,Symbol,Conid,ListingExchange,ISIN,FIGI',
        'DATA,META,STK,AAPL,10001,NASDAQ,US0378331005,SYNTHETIC-FIGI',
        'HEADER,CTRN,AccountID,Currency,DateTime,Amount,Type,TradeID',
        'DATA,CTRN,SYNTHETIC-ACCOUNT,USD,20260105;103000,-21,Synthetic cash type,SYNTHETIC-LINK-1',
        'HEADER,STFU,AccountID,Currency,Date,SettleDate,ActivityCode,Amount,TransactionID,TradeID,Balance',
        'DATA,STFU,SYNTHETIC-ACCOUNT,USD,20260105,20260106,BUY,-21,SYNTHETIC-LEDGER-ID,SYNTHETIC-LINK-1,79',
        'HEADER,CRTT,AccountID,Currency,StartingCash,EndingCash,FromDate,ToDate',
        'DATA,CRTT,SYNTHETIC-ACCOUNT,USD,100,79,20260101,20260131',
        'HEADER,CORP,AccountID,Type,Conid,DateTime,Quantity',
        'DATA,CORP,SYNTHETIC-ACCOUNT,FS,10002,20260105;120000,1'
      ].join('\n')
    }
  );
}
export function ibkrTradeOnly() {
  return ibkrCsv(
    {},
    {
      omit: [
        'IBCommission',
        'IBCommissionCurrency',
        'Taxes',
        'NetCash',
        'SettleDateTarget'
      ]
    }
  )
    .split('\n')
    .filter(
      (line) =>
        !line.includes(',ACCT,') &&
        !line.includes(',STFU,') &&
        !line.includes(',CRTT,')
    )
    .join('\n');
}
