import {
  ibkrCsv,
  ibkrProfile,
  ibkrTradeOnly
} from './__fixtures__/ibkr-flex.synthetic';
import { IbkrFlexAdapter } from './ibkr-flex.adapter';

const parser = new IbkrFlexAdapter();
const status = (csv: string, name: string) =>
  parser.parse(csv).capabilities.find((cap) => cap.name === name).status;
describe('IBKR Profile v1 capabilities and evidence', () => {
  it('accepts the configured synthetic profile, preserving controls separately', () => {
    const report = parser.parse(ibkrProfile());
    expect(report.capabilities.map((cap) => cap.status)).toEqual(
      Array(5).fill('AVAILABLE')
    );
    expect(report.accountingCoverage).toBe('UNVERIFIED');
    expect(
      report.operations.filter((op) => op.section === 'TRNT')
    ).toHaveLength(1);
    expect(report.operations[0]).toMatchObject({
      isin: 'US0378331005',
      exchange: 'NASDAQ',
      figi: 'SYNTHETIC-FIGI',
      taxCurrency: 'USD'
    });
    expect(report.operations[0].instrumentEvidence).toHaveLength(1);
    expect(report.cashLinks[0]).toMatchObject({
      status: 'MATCHED',
      cashNet: '-21',
      difference: '0'
    });
    expect(report.cashBalances[0]).toMatchObject({
      status: 'MATCHED',
      ledgerAmount: '-21',
      difference: '0'
    });
    expect(
      report.evidence.find((row) => row.section === 'CTRN').relatedEvidenceLine
    ).toBeTruthy();
    expect(report.diagnostics.map((d) => d.code)).toContain('CASH_DATES');
  });
  it('allows a limited trade-only preview without pretending missing costs are zero', () => {
    const report = parser.parse(ibkrTradeOnly());
    expect(report.compatibility).toBe('PARTIAL');
    expect(
      report.capabilities.find((cap) => cap.name === 'TRADES').status
    ).toBe('AVAILABLE');
    expect(
      report.capabilities.find((cap) => cap.name === 'CASH_TRANSACTIONS').status
    ).toBe('UNAVAILABLE');
    expect(report.operations[0]).toMatchObject({
      commission: null,
      tax: null,
      taxCurrency: null,
      net: { value: null, origin: 'UNKNOWN' }
    });
  });
  it('accepts official Trade ID without assuming it aliases Transaction ID', () => {
    expect(
      status(
        ibkrCsv({ TradeID: 'SYNTHETIC-ID' }, { omit: ['TransactionID'] }),
        'TRADES'
      )
    ).toBe('AVAILABLE');
    expect(status(ibkrCsv({}, { omit: ['TransactionID'] }), 'TRADES')).toBe(
      'INVALID'
    );
  });
  it('supports repeated reordered headers and optional columns per record', () => {
    const first = ibkrCsv();
    const next = ibkrCsv(
      { TransactionID: 'SYNTHETIC-2' },
      { reverse: true, omit: ['Taxes'] }
    ).split('\n');
    const report = parser.parse(first + '\n' + next.slice(2, 4).join('\n'));
    expect(report.operations).toHaveLength(2);
    expect(report.operations.map((op) => op.status)).toEqual([
      'SUPPORTED',
      'SUPPORTED'
    ]);
    expect(report.operations[1].tax).toBeNull();
  });
  it.each([
    ['SYNTHETIC-LINK-1,79', 'OTHER-ID,79', 'PARTIAL', 'COUNTERPART_MISSING'],
    ['BUY,-21,', 'BUY,-22,', 'INVALID', 'CASH_DIFFERENCE'],
    [
      'USD,20260105,20260106,BUY',
      'EUR,20260105,20260106,BUY',
      'INVALID',
      'CURRENCY'
    ],
    ['USD,100,79,', 'USD,100,78,', 'INVALID', 'CASH_DIFFERENCE']
  ])(
    'diagnoses evidence mismatch %s',
    (before, after, expected, diagnostic) => {
      const report = parser.parse(ibkrProfile().replace(before, after));
      expect(
        report.capabilities.find((cap) => cap.name === 'CASH_RECONCILIATION')
          .status
      ).toBe(expected);
      expect(report.diagnostics.map((d) => d.code)).toContain(diagnostic);
    }
  );
  it('never links equal amounts/dates or identically named native IDs without Trade ID', () => {
    const report = parser.parse(
      ibkrProfile()
        .replaceAll('SYNTHETIC-LINK-1', '')
        .replace('SYNTHETIC-LEDGER-ID', 'SYNTHETIC-TRADE-1')
    );
    expect(report.cashLinks[0].status).toBe('MISSING');
    expect(
      report.evidence.filter((row) => row.relatedOperationLine !== null)
    ).toHaveLength(0);
  });
  it('detects duplicate ledger IDs and ambiguous counterparts without deleting source lines', () => {
    const csv = ibkrProfile();
    const ledger = csv.split('\n').find((line) => line.startsWith('DATA,STFU'));
    const report = parser.parse(csv + '\n' + ledger);
    expect(report.cashLinks[0].status).toBe('AMBIGUOUS');
    expect(
      report.evidence.filter((row) => row.section === 'STFU')
    ).toHaveLength(2);
    expect(report.diagnostics.map((d) => d.code)).toContain('DUPLICATE_ID');
  });
  it('rejects conflicting instrument metadata and never joins a ticker alone', () => {
    expect(
      status(
        ibkrProfile().replace(
          'US0378331005,SYNTHETIC-FIGI',
          'US5949181045,SYNTHETIC-FIGI'
        ) + '\nDATA,META,STK,AAPL,10001,NASDAQ,US0378331005,OTHER-FIGI',
        'INSTRUMENT_IDENTITY'
      )
    ).toBe('INVALID');
    const report = parser.parse(
      ibkrProfile().replace('STK,AAPL,10001,NASDAQ', 'STK,AAPL,10099,NASDAQ')
    );
    expect(report.operations[0].isin).toBeNull();
  });
  it('preserves multiple currencies without conversion or summing cash representations twice', () => {
    const csv =
      ibkrProfile() +
      '\nDATA,CRTT,SYNTHETIC-ACCOUNT,EUR,50,55,20260101,20260131\nDATA,STFU,SYNTHETIC-ACCOUNT,EUR,20260105,20260105,DEP,5,SYNTHETIC-EUR,,55';
    const report = parser.parse(csv);
    expect(
      report.cashBalances.map((row) => [row.currency, row.ledgerAmount])
    ).toEqual([
      ['USD', '-21'],
      ['EUR', '5']
    ]);
    expect(report.cashBalances.every((row) => row.status === 'MATCHED')).toBe(
      true
    );
  });
  it('keeps two instrument identities and cost currencies separate', () => {
    const other = ibkrCsv({
      Symbol: 'MSFT',
      Conid: '10002',
      ISIN: 'US5949181045',
      TransactionID: 'SYNTHETIC-2',
      CurrencyPrimary: 'EUR',
      IBCommissionCurrency: 'USD'
    })
      .split('\n')
      .slice(2, 4)
      .join('\n');
    const report = parser.parse(ibkrProfile() + '\n' + other);
    expect(
      report.operations
        .filter((op) => op.section === 'TRNT')
        .map((op) => op.isin)
    ).toEqual(['US0378331005', 'US5949181045']);
    expect(report.operations.at(-1)).toMatchObject({
      tradeCurrency: 'EUR',
      commissionCurrency: 'USD',
      taxCurrency: 'EUR',
      status: 'SUPPORTED'
    });
  });
  it.each(['1e3', '1,000', 'NaN', '0.0000000000001'])(
    'rejects unsafe numeric syntax %s',
    (Quantity) => {
      expect(status(ibkrCsv({ Quantity }), 'TRADES')).toBe('INVALID');
    }
  );
  it('accepts configured date/time variants without timezone conversion', () => {
    const report = parser.parse(
      ibkrCsv({
        TradeDate: '2026-01-05',
        DateTime: '2026-01-05;10:30:00 Europe/Rome'
      })
    );
    expect(report.operations[0].operationDate).toBe('2026-01-05');
    expect(report.operations[0].status).toBe('SUPPORTED');
    expect(report.operations[0].sourceValues.DateTime).toContain('Europe/Rome');
  });
  it('does not disguise a missing required field in a repeated schema', () => {
    const next = ibkrCsv(
      { TransactionID: 'SYNTHETIC-2' },
      { omit: ['Quantity'] }
    )
      .split('\n')
      .slice(2, 4)
      .join('\n');
    expect(status(ibkrCsv() + '\n' + next, 'TRADES')).toBe('INVALID');
  });
  it('invalidates malformed corporate evidence independently of trade identity', () => {
    const report = parser.parse(
      ibkrProfile().replace(
        'FS,10002,20260105;120000,1',
        'FS,10002,invalid,not-a-number'
      )
    );
    expect(
      report.capabilities.find((cap) => cap.name === 'CORPORATE_ACTIONS').status
    ).toBe('INVALID');
    expect(
      report.capabilities.find((cap) => cap.name === 'INSTRUMENT_IDENTITY')
        .status
    ).toBe('AVAILABLE');
  });
  it.each([
    ['USD,100,79,20260101,20260131', 'USD,bad,79,20260101,20260131', 'NUMBER'],
    ['USD,100,79,20260101,20260131', 'USD,100,79,20260230,20260131', 'DATE']
  ])('diagnoses malformed explicit balance controls', (before, after, code) => {
    const report = parser.parse(ibkrProfile().replace(before, after));
    expect(
      report.capabilities.find((cap) => cap.name === 'CASH_RECONCILIATION')
        .status
    ).toBe('INVALID');
    expect(
      report.diagnostics.some((d) => d.section === 'CRTT' && d.code === code)
    ).toBe(true);
  });
  it('does not mistake corporate activity with security identifiers for instrument metadata', () => {
    const csv = ibkrProfile()
      .replace(
        'HEADER,CORP,AccountID,Type,Conid,DateTime,Quantity',
        'HEADER,CORP,AccountID,Type,Conid,DateTime,Quantity,AssetClass,Symbol,ListingExchange,ISIN'
      )
      .replace(
        'FS,10002,20260105;120000,1',
        'FS,10002,20260105;120000,1,STK,MSFT,NASDAQ,US5949181045'
      );
    const report = parser.parse(csv);
    expect(report.operations.find((op) => op.section === 'CORP').kind).toBe(
      'UNSUPPORTED'
    );
    expect(report.operations[0].instrumentEvidence).toHaveLength(1);
  });
  it('produces deterministic output and does not mutate input', () => {
    const csv = ibkrProfile();
    expect(parser.parse(csv)).toEqual(parser.parse(csv));
  });
});
