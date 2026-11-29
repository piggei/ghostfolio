import { Big } from 'big.js';

/** Official UI labels are spelling-normalized, not guessed economic aliases.
 * CurrencyPrimary is observed in public Flex. ClientAccountID is a retained
 * compatibility alias observed only in public Trades; Flex serialization is unverified.
 * STFU is an observed code; instrument metadata is identified by an explicit
 * distinguishing schema because its code is absent from the official code table. */
export const flexField = (name: string) => {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    (
      { clientaccountid: 'accountid', currencyprimary: 'currency' } as Record<
        string,
        string
      >
    )[key] ?? key
  );
};
export const flexDay = (value: string): string | null => {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value);
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === iso &&
    iso >= '1900-01-01'
    ? iso
    : null;
};
export interface FlexRecord {
  section: string;
  line: number;
  values: Record<string, string>;
  raw: Record<string, string>;
}
export const instrumentSchema = (keys: string[]) =>
  ['assetclass', 'symbol', 'conid', 'listingexchange'].every((key) =>
    keys.includes(key)
  ) &&
  ['isin', 'securityid', 'figi', 'cusip'].some((key) => keys.includes(key)) &&
  !keys.includes('quantity') &&
  !keys.includes('amount') &&
  !keys.includes('datetime') &&
  !keys.includes('date') &&
  !keys.includes('tradedate') &&
  !keys.includes('activitycode') &&
  !keys.includes('transactiontype');
export const brokerMarket = (value: string) => {
  const key = value.toUpperCase();
  return (
    (
      {
        NASDAQ: 'XNAS',
        NMS: 'XNAS',
        NGM: 'XNAS',
        NCM: 'XNAS',
        NYSE: 'XNYS',
        NYQ: 'XNYS',
        ARCA: 'ARCX',
        'NYSE ARCA': 'ARCX',
        PCX: 'ARCX',
        GER: 'XETR',
        XETRA: 'XETR',
        AMS: 'XAMS',
        'EURONEXT AMSTERDAM': 'XAMS',
        PAR: 'XPAR',
        'EURONEXT PARIS': 'XPAR',
        LSE: 'XLON',
        'LONDON STOCK EXCHANGE': 'XLON',
        EBS: 'XSWX',
        'SIX SWISS EXCHANGE': 'XSWX',
        FRA: 'XFRA',
        FRANKFURT: 'XFRA',
        MIL: 'XMIL',
        'BORSA ITALIANA': 'XMIL'
      } as Record<string, string>
    )[key] ?? key
  );
};

export const flexDecimal = (value: string | undefined): string | null => {
  if (!value || !/^-?\d+(?:\.\d+)?$/.test(value) || value.length > 60)
    return null;
  const number = new Big(value);
  return number.abs().lt('1e20') && number.eq(number.round(12, Big.roundDown))
    ? number.toFixed()
    : null;
};
export const flexTimestampDay = (value: string): string | null => {
  const match =
    /^(\d{8}|\d{4}-\d{2}-\d{2})[; T]((?:[01]\d|2[0-3])[0-5]\d[0-5]\d|(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?: ?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d|[A-Z][A-Za-z_/]*))?$/.exec(
      value
    );
  return match ? flexDay(match[1]) : null;
};
