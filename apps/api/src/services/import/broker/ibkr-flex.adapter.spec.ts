import { ibkrCsv } from './__fixtures__/ibkr-flex.synthetic';
import { IbkrFlexAdapter } from './ibkr-flex.adapter';

const parser = new IbkrFlexAdapter();
const trade = (csv = ibkrCsv()) =>
  parser.parse(csv).operations.find((op) => op.section === 'TRNT');

describe('IBKR Activity Flex read-only report parser', () => {
  it('recognizes the configured multi-section profile without claiming accounting completeness', () => {
    expect(parser.recognizes(ibkrCsv())).toBe(true);
    const report = parser.parse(ibkrCsv());
    expect(report.compatibility).toBe('PARTIAL');
    expect(report.accountingCoverage).toBe('UNVERIFIED');
    expect(report.mode).toBe('PREVIEW_ONLY');
    expect(report.counts).toEqual({
      parsed: 1,
      supported: 1,
      unsupported: 0,
      invalid: 0
    });
    expect(trade()).toMatchObject({
      kind: 'BUY',
      quantity: '2',
      signedQuantity: '2',
      price: '10',
      commission: '-1',
      gross: { value: '-20', origin: 'SOURCE' },
      net: { value: '-21', origin: 'SOURCE' },
      instrumentCurrency: null,
      cashCurrency: null
    });
  });
  it.each(['USD', 'EUR'])(
    'preserves %s trades without FX inference',
    (currency) => {
      const op = trade(
        ibkrCsv({ CurrencyPrimary: currency, IBCommissionCurrency: currency })
      );
      expect(op.tradeCurrency).toBe(currency);
      expect(op.gross.value).toBe('-20');
    }
  );
  it.each(['COMMON', 'ETF'])('recognizes ordinary %s sells', (SubCategory) => {
    expect(
      trade(
        ibkrCsv({
          SubCategory,
          'Buy/Sell': 'SELL',
          OpenCloseIndicator: 'C',
          Quantity: '-2',
          Proceeds: '20',
          NetCash: '19'
        })
      )
    ).toMatchObject({ kind: 'SELL', status: 'SUPPORTED', quantity: '2' });
  });
  it('accepts the official Account ID spelling and the separately documented legacy alias', () => {
    for (const csv of [
      ibkrCsv(),
      ibkrCsv().replace('"ClientAccountID"', '"AccountID"')
    ]) {
      expect(trade(csv).sourceAccount).toBe('SYNTHETIC-ACCOUNT');
      expect(
        parser.parse(csv).capabilities.find((cap) => cap.name === 'TRADES')
          .status
      ).toBe('AVAILABLE');
    }
  });
  it('maps columns by header, both marker orders, BOM and quoted embedded newlines', () => {
    const report = parser.parse(
      '\uFEFF' +
        ibkrCsv({ Description: 'Quoted, first\nsecond' }, { reverse: true })
          .replace('HEADER,ACCT', 'ACCT,HEADER')
          .replace('DATA,ACCT', 'ACCT,DATA')
    );
    expect(report.compatibility).toBe('PARTIAL');
    expect(report.operations[0].sourceValues.Description).toBe(
      'Quoted, first\nsecond'
    );
    expect(report.operations[0].line).toBe(4);
    expect(report.sections.find((s) => s.code === 'STFU')).toBeDefined();
  });
  it.each([
    '',
    'ClientAccountID,Symbol\nSYNTHETIC,AAPL',
    'DATA,TRNT,missing header',
    'HEADER,TRNT,Symbol,Symbol',
    '"HEADER,TRNT,Symbol'
  ])('rejects unreliable structure: %s', (csv) => {
    expect(parser.parse(csv).compatibility).toBe('INCOMPATIBLE');
  });
  it('keeps an incomplete report inspectable and distinguishes unknown from derived', () => {
    const report = parser.parse(
      ibkrCsv({}, { omit: ['Proceeds', 'NetCash', 'SettleDateTarget'] }).split(
        'HEADER,STFU'
      )[0]
    );
    expect(report.compatibility).toBe('PARTIAL');
    expect(report.missingSections).toEqual(['STFU', 'CRTT', 'CTRN', 'CORP']);
    expect(report.operations[0]).toMatchObject({
      settlementDate: null,
      gross: { value: '-20', origin: 'DERIVED' },
      net: { value: '-21', origin: 'DERIVED' }
    });
  });
  it('retains unknown sections as diagnostic unsupported operations', () => {
    const report = parser.parse(
      ibkrCsv({}, { extra: 'HEADER,ZZZZ,Amount\nDATA,ZZZZ,500' })
    );
    expect(report.sections.find((s) => s.code === 'ZZZZ').rows).toBe(1);
    expect(report.operations.at(-1).kind).toBe('UNSUPPORTED');
    expect(
      report.diagnostics.some(
        (d) => d.code === 'UNSUPPORTED' && d.section === 'ZZZZ'
      )
    ).toBe(true);
  });
  it.each([
    [{ AssetClass: 'OPT', Multiplier: '100' }, 'UNSUPPORTED'],
    [{ TransactionType: 'BookTrade', 'Notes/Codes': 'A' }, 'LIFECYCLE'],
    [{ 'Notes/Codes': 'Ex' }, 'LIFECYCLE'],
    [{ 'Notes/Codes': 'Ep' }, 'LIFECYCLE'],
    [{ AssetClass: 'CASH', Symbol: 'EUR.USD' }, 'UNSUPPORTED'],
    [{ 'Buy/Sell': 'SELL', OpenCloseIndicator: 'O' }, 'POSITION'],
    [{ OpenCloseIndicator: 'C' }, 'POSITION'],
    [{ OpenCloseIndicator: 'C;O' }, 'POSITION']
  ])(
    'never forces an unsupported event into BUY/SELL (%j)',
    (changes, reason) => {
      const op = trade(ibkrCsv(changes));
      expect(op.kind).toBe('UNSUPPORTED');
      expect(op.diagnosticCodes).toContain(reason);
    }
  );
  it('retains corporate actions, cash and transfers without using them as trades or double booking cash', () => {
    const report = parser.parse(
      ibkrCsv(
        {},
        {
          extra:
            'HEADER,CORP,Quantity,Type\nDATA,CORP,-9,FS\nDATA,STFU,USD,20260105,SELL,20,SYNTHETIC-CASH\nHEADER,TRFR,Quantity\nDATA,TRFR,10'
        }
      )
    );
    expect(report.counts.unsupported).toBe(2);
    expect(
      report.operations
        .filter((op) => op.section !== 'TRNT')
        .every((op) => op.kind === 'UNSUPPORTED')
    ).toBe(true);
  });
  it.each([
    [{ TradeDate: '20260230' }, 'DATE'],
    [{ DateTime: '20260105;256100' }, 'DATE'],
    [{ Quantity: 'bad' }, 'NUMBER'],
    [{ TradePrice: '-1' }, 'NUMBER'],
    [{ CurrencyPrimary: '' }, 'CURRENCY'],
    [{ NetCash: '-99' }, 'AMOUNTS'],
    [{ ISIN: 'US0000000000' }, 'IDENTIFIER'],
    [{ Conid: 'invalid' }, 'IDENTIFIER']
  ])('flags invalid data (%j) without repairing values', (changes, code) => {
    const op = trade(ibkrCsv(changes));
    expect(op.status).toBe('INVALID');
    expect(op.diagnosticCodes).toContain(code);
  });
  it('does not derive cross-currency net cash or substitute a missing commission currency', () => {
    const op = trade(
      ibkrCsv({ IBCommissionCurrency: 'EUR' }, { omit: ['NetCash'] })
    );
    expect(op.net.value).toBeNull();
    expect(op.commissionCurrency).toBe('EUR');
    expect(
      trade(ibkrCsv({}, { omit: ['IBCommissionCurrency'] })).commissionCurrency
    ).toBeNull();
  });
  it('rejects absent identity and duplicate IDs without eliminating distinct fills', () => {
    expect(
      parser
        .parse(ibkrCsv({}, { omit: ['ClientAccountID', 'TransactionID'] }))
        .capabilities.find((cap) => cap.name === 'TRADES').status
    ).toBe('INVALID');
    const csv = ibkrCsv();
    const row = csv.split('\n')[3];
    const duplicate = parser.parse(csv + '\n' + row);
    expect(
      duplicate.capabilities.find((cap) => cap.name === 'TRADES').status
    ).toBe('INVALID');
    expect(duplicate.counts.invalid).toBe(2);
    const distinct = parser.parse(
      csv + '\n' + row.replace('SYNTHETIC-TRADE-1', 'SYNTHETIC-TRADE-2')
    );
    expect(distinct.counts.supported).toBe(2);
  });
  it('groups repeated diagnostics and preserves physical source lines after multiline records', () => {
    const csv = ibkrCsv({
      Description: 'first\nsecond',
      IBCommissionCurrency: ''
    });
    const report = parser.parse(
      csv +
        '\n' +
        csv
          .split('\n')
          .slice(3, 5)
          .join('\n')
          .replace('SYNTHETIC-TRADE-1', 'SYNTHETIC-TRADE-2')
    );
    const group = report.diagnostics.find(
      (d) => d.code === 'CURRENCY' && d.section === 'TRNT'
    );
    expect(group.lines).toHaveLength(2);
    expect(group.lines[1]).toBeGreaterThan(group.lines[0]);
  });
  it('recognizes an ordinary ETF buy without treating its source currency as account currency', () => {
    const op = trade(
      ibkrCsv({
        SubCategory: 'ETF',
        CurrencyPrimary: 'EUR',
        IBCommissionCurrency: 'EUR'
      })
    );
    expect(op).toMatchObject({
      kind: 'BUY',
      status: 'SUPPORTED',
      accountCurrency: 'USD',
      tradeCurrency: 'EUR',
      instrumentCurrency: null
    });
  });
  it('diagnoses malformed unsupported cash rows without interpreting them as trades', () => {
    const report = parser.parse(
      ibkrCsv(
        {},
        { extra: 'DATA,STFU,BAD-CURRENCY,20260231,DIV,bad,SYNTHETIC-CASH' }
      )
    );
    expect(report.operations).toHaveLength(1);
    expect(
      report.evidence.find((row) => row.section === 'STFU').sourceValues.Amount
    ).toBe('bad');
    expect(report.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['DATE', 'NUMBER', 'CURRENCY'])
    );
    expect(
      report.capabilities.find((cap) => cap.name === 'CASH_RECONCILIATION')
        .status
    ).toBe('INVALID');
  });
});
