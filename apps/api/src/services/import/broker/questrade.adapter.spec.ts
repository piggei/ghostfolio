import { QUESTRADE_COLUMNS, QuestradeAdapter } from './questrade.adapter';

// Synthetic public fixture contributed by @roxroy:
// https://github.com/ghostfolio/ghostfolio/discussions/6004#discussioncomment-20501184
const trades = [
  '2026-12-01,2026-12-02,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,10,40.00,-400.00,0.00,-400.00,CAD,00000000,Trades,Margin',
  '2026-12-02,2026-12-03,Buy,MSFT,Microsoft Corp,2,410.00,-820.00,-4.95,-824.95,USD,00000000,Trades,Margin',
  '2026-12-03,2026-12-04,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,2,41.00,-82.00,0.00,-82.00,CAD,00000000,Trades,Margin',
  '2026-12-03,2026-12-04,Buy,XIC,iShares Core S&P/TSX Capped Composite Index ETF,3,41.00,-123.00,0.00,-123.00,CAD,00000000,Trades,Margin',
  '2026-12-04,2026-12-07,Sell,XIC,iShares Core S&P/TSX Capped Composite Index ETF,-4,42.00,168.00,0.00,168.00,CAD,00000000,Trades,Margin'
];
const header = QUESTRADE_COLUMNS.join(',');
const csv = (...rows: string[]) => [header, ...rows].join('\n');
const adapter = new QuestradeAdapter();
const row = (value: string) => adapter.parse(csv(value)).rows[0];

describe('Questrade Account Activity read-only parser', () => {
  it('recognizes the public synthetic fixture and reconciles each currency independently', () => {
    const report = adapter.parse(csv(...trades));
    expect(adapter.recognizes(csv(...trades))).toBe(true);
    expect(report).toMatchObject({
      format: 'QUESTRADE_ACCOUNT_ACTIVITY',
      mode: 'PREVIEW_ONLY',
      accountingCoverage: 'UNVERIFIED',
      counts: { TRADE_CANDIDATE: 5, UNSUPPORTED: 0, INVALID: 0, AMBIGUOUS: 0 }
    });
    expect(report.groups).toHaveLength(2);
    expect(
      report.groups.find((group) => group.currency === 'CAD')
    ).toMatchObject({
      sourceAccount: '00000000',
      observedNet: '-437',
      candidateNet: '-437'
    });
    expect(
      report.groups.find((group) => group.currency === 'USD')
    ).toMatchObject({
      observedNet: '-824.95',
      candidateNet: '-824.95'
    });
    expect(report.rows[1]).toMatchObject({
      kind: 'BUY',
      quantity: '2',
      price: '410',
      gross: '-820',
      commission: '-4.95',
      fee: '4.95',
      net: '-824.95'
    });
    expect(report.rows[4]).toMatchObject({
      kind: 'SELL',
      quantity: '4',
      gross: '168',
      net: '168'
    });
    expect(new Set(report.rows.map((item) => item.rowHash)).size).toBe(5);
  });

  it('keeps canonical identity independent of row position, column order, BOM, quoting and decimal scale', () => {
    const original = adapter.parse(csv(...trades));
    const reordered = [header, ...trades].map((line) =>
      line
        .split(',')
        .reverse()
        .map((cell) => `"${cell}"`)
        .join(',')
    );
    const converted =
      '\uFEFF' + [reordered[0], ...reordered.slice(1).reverse()].join('\r\n');
    expect(
      adapter
        .parse(converted)
        .rows.map((item) => item.rowHash)
        .sort()
    ).toEqual(original.rows.map((item) => item.rowHash).sort());
    expect(
      row(trades[0].replace('40.00', '40.0').replace('-400.00', '-400.000'))
        .rowHash
    ).toBe(original.rows[0].rowHash);
    // Freeze the V1 serialization so future parser changes cannot alter identity.
    expect(row(trades[0]).rowHash).toBe(
      '402c2e7f1632a8d9d6975cb33bc8be5aeb15b64db2cdea60d6694eb3bfb7b435'
    );
    expect(adapter.parse(csv(trades[3])).rows[0].rowHash).toBe(
      original.rows[3].rowHash
    );
  });

  it('gives a corrected financial row a new identity rather than pretending to match it', () => {
    const corrected = trades[0]
      .replace(',10,40.00,', ',11,40.00,')
      .replaceAll('-400.00', '-440.00');
    expect(row(corrected).status).toBe('TRADE_CANDIDATE');
    expect(row(corrected).rowHash).not.toBe(row(trades[0]).rowHash);
  });

  it('retains the source unit price and accepts a consistent cent-rounded principal', () => {
    const rounded = trades[0]
      .replace(',10,40.00,', ',3,40.33333333,')
      .replaceAll('-400.00', '-121.00');
    expect(row(rounded)).toMatchObject({
      status: 'TRADE_CANDIDATE',
      price: '40.33333333',
      gross: '-121',
      net: '-121'
    });
  });

  it('preserves distinct fills and marks every indistinguishable occurrence without dropping rows', () => {
    const report = adapter.parse(csv(trades[2], trades[3], trades[2]));
    expect(report.rows.map((item) => item.status)).toEqual([
      'AMBIGUOUS',
      'TRADE_CANDIDATE',
      'AMBIGUOUS'
    ]);
    expect(report.rows[0].diagnosticCodes).toContain('AMBIGUOUS_IDENTITY');
    expect(report.groups[0]).toMatchObject({
      observedNet: '-287',
      candidateNet: '-123'
    });
  });

  it('preserves account identifiers including leading zeros and isolates account/currency groups', () => {
    const original = row(trades[0]);
    const different = row(trades[0].replace('00000000', '00000001'));
    expect(different.rowHash).not.toBe(original.rowHash);
    expect(different.groupKey).not.toBe(original.groupKey);
    expect(
      adapter.parse(
        csv(trades[0], trades[0].replace('00000000', '00000001'), trades[1])
      ).groups
    ).toHaveLength(3);
  });

  it('retains the source time in identity and normalizes equivalent time representations', () => {
    const morning = trades[0].replace('2026-12-01', '2026-12-01 09:30:00 AM');
    const iso = morning.replace(' 09:30:00 AM', 'T09:30:00');
    expect(row(morning).operationDate).toBe('2026-12-01');
    expect(row(morning).rowHash).toBe(row(iso).rowHash);
    expect(row(morning).rowHash).not.toBe(row(trades[0]).rowHash);
    expect(row(morning.replace('AM', 'PM')).rowHash).not.toBe(
      row(morning).rowHash
    );
  });

  it('preserves punctuation in tickers and tracks physical lines after quoted multiline descriptions', () => {
    const data = trades[0]
      .replace(',XIC,', ',DLR.U,')
      .replace(
        'iShares Core S&P/TSX Capped Composite Index ETF',
        '"First, line\r\nSecond ""quoted"" line"'
      );
    const report = adapter.parse(csv(data, trades[1]));
    expect(report.rows[0].sourceValues.Symbol).toBe('DLR.U');
    expect(report.rows[0].sourceValues.Description).toBe(
      'First, line\nSecond "quoted" line'
    );
    expect(report.rows.map((item) => item.line)).toEqual([2, 4]);
  });

  it.each([
    [trades[0].replace('2026-12-01', '2026-02-30'), 'DATE'],
    [trades[0].replace('2026-12-01', '2026-12-01 13:30:00 AM'), 'DATE'],
    [trades[0].replace(',40.00,', ',1e3,'), 'NUMBER'],
    [trades[0].replace(',40.00,', ',40.0000000000001,'), 'NUMBER'],
    [trades[0].replace(',10,40.00,', ',-10,40.00,'), 'AMOUNTS'],
    [trades[1].replace(',-4.95,', ',4.95,'), 'AMOUNTS'],
    [trades[1].replace('-824.95', '-824.94'), 'AMOUNTS'],
    [
      trades[0].replace(',-400.00,0.00,-400.00,', ',-399.00,0.00,-399.00,'),
      'AMOUNTS'
    ],
    [trades[0].replace(',CAD,', ',EUR,'), 'CURRENCY'],
    [trades[0].replace(',00000000,', ',,'), 'ACCOUNT'],
    [trades[0].replace(',XIC,', ',,'), 'INSTRUMENT'],
    [trades[0].replace(',0.00,-400.00,', ',,-400.00,'), 'NUMBER']
  ])('retains invalid rows with diagnostics (%s)', (value, code) => {
    expect(row(value).status).toBe('INVALID');
    expect(row(value).diagnosticCodes).toContain(code);
  });

  it('retains non-trades without applying trade arithmetic or inventing a financial category', () => {
    const deposit =
      '2026-12-01,,DEP,,Synthetic deposit,0,0,0,0,500,CAD,00000000,Deposits,Margin';
    const interest =
      '2026-12-01,,,,Synthetic interest,0,0,0,0,-10,CAD,00000000,Interest,Margin';
    const report = adapter.parse(csv(deposit, interest, trades[0]));
    expect(report.rows.map((item) => item.status)).toEqual([
      'UNSUPPORTED',
      'UNSUPPORTED',
      'TRADE_CANDIDATE'
    ]);
    expect(report.groups[0]).toMatchObject({
      observedNet: '90',
      candidateNet: '-400'
    });
    expect(row(trades[0].replace(',Trades,', ',Others,')).kind).toBe(
      'UNSUPPORTED'
    );
  });

  it('never substitutes zero for unknown net cash', () => {
    const missing =
      '2026-12-01,,DEP,,Synthetic deposit,0,0,0,0,,CAD,00000000,Deposits,Margin';
    const report = adapter.parse(csv(trades[0], missing));
    expect(report.rows[1].status).toBe('INVALID');
    expect(report.groups[0].observedNet).toBeNull();
    expect(report.groups[0].candidateNet).toBe('-400');
  });

  it('rejects unreliable CSV structure, encoding and dimensional limits', () => {
    for (const data of [
      '',
      header,
      csv(trades[0]).replace('Settlement Date', 'Transaction Date'),
      csv(trades[0]).replace('Settlement Date', 'Unknown Date'),
      csv(trades[0] + ',unexpected'),
      csv('"unterminated'),
      csv(trades[0]) + '\uFFFD',
      csv(trades[0]) + '\0',
      'x'.repeat(2_000_001),
      csv(
        trades[0].replace(
          'iShares Core S&P/TSX Capped Composite Index ETF',
          'x'.repeat(1001)
        )
      ),
      csv(...Array.from({ length: 5001 }, () => trades[0]))
    ])
      expect(() => adapter.parse(data)).toThrow();
    expect(adapter.recognizes('Date,Type,Symbol')).toBe(false);
  });
});
