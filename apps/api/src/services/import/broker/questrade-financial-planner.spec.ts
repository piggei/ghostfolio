import {
  buildQuestradeFinancialDraft,
  questradeOrderNumber,
  questradeSourceKey
} from './questrade-financial-planner';
import { QuestradeInstrumentResolver } from './questrade-instrument-resolver';
import { QuestradePreviewCoordinator } from './questrade-preview';
import type { QuestradeCatalogEntry } from './questrade-preview';
import { QUESTRADE_COLUMNS, QuestradeAdapter } from './questrade.adapter';

const buy =
  '2026-01-02,2026-01-05,Buy,XIC,iShares Core ETF,10,40,-400,0,-400,CAD,00000000,Trades,Margin';
const msft =
  '2026-01-02,2026-01-05,Buy,MSFT,Microsoft Corp,2,410,-820,-4.95,-824.95,USD,00000000,Trades,Margin';
const fill = buy
  .replace('2026-01-02,2026-01-05', '2026-01-03,2026-01-06')
  .replace(',10,40,-400,0,-400,', ',2,41,-82,0,-82,');
const fill2 = fill.replace(',2,41,-82,0,-82,', ',3,41,-123,0,-123,');
const sell = buy
  .replace('2026-01-02,2026-01-05,Buy', '2026-01-04,2026-01-07,Sell')
  .replace(',10,40,-400,0,-400,', ',-4,42,168,0,168,');
const interest =
  '2026-01-02,2026-01-05,,,Interest,0,0,0,0,-3,CAD,00000000,Interest,Margin';
const csv = (...rows: string[]) =>
  [QUESTRADE_COLUMNS.join(','), ...rows].join('\n');
const sample = csv(buy, msft, fill, fill2, sell);

async function preview(
  data: string,
  currency = 'CAD',
  options: {
    confirm?: boolean;
    excluded?: string[];
    profiles?: QuestradeCatalogEntry[];
  } = {}
) {
  const report = new QuestradeAdapter().parse(data);
  const groupKey = report.groups.find(
    (group) => group.currency === currency
  )!.key;
  const coordinator = new QuestradePreviewCoordinator(
    {
      accounts: async () => [
        {
          id: 'target',
          name: 'Target',
          currency,
          cash: { currency, openingDate: '2025-01-01', revision: 3 }
        }
      ],
      profiles: async () => options.profiles ?? []
    },
    new QuestradeInstrumentResolver({
      search: async ({ query }) => ({
        status: 'OK',
        items: [{ symbol: query === 'XIC' ? 'XIC.TO' : query }]
      }),
      getListingQuote: async ({ symbol }) => ({
        symbol,
        currency: symbol === 'XIC.TO' ? 'CAD' : 'USD',
        exchange: symbol === 'XIC.TO' ? 'TOR' : 'NMS',
        assetSubClass: symbol === 'XIC.TO' ? 'ETF' : 'STOCK',
        name: symbol
      })
    })
  );
  const input = {
    csv: data,
    groupKey,
    accountId: 'target',
    useOperationDate: true,
    excluded: options.excluded ?? []
  };
  const initial = await coordinator.preview(input, 'owner');
  if (options.confirm === false) return initial;
  const symbols = Object.fromEntries(
    initial
      .selection!.instruments.filter((item) => item.candidates.length === 1)
      .map((item) => [item.key, item.candidates[0].key])
  );
  return coordinator.preview({ ...input, symbols }, 'owner');
}

describe('Questrade financial draft', () => {
  it('maps all CAD trades independently, preserves fills and reconciles the five-trade sample by currency', async () => {
    const draft = buildQuestradeFinancialDraft(await preview(sample));
    expect(draft).toMatchObject({
      format: 'QUESTRADE_ACCOUNT_ACTIVITY',
      mode: 'FINANCIAL_DRAFT',
      executionAllowed: false,
      accountingCoverage: 'UNVERIFIED',
      accountId: 'target',
      currency: 'CAD',
      accountRevision: 3,
      datePolicy: 'OPERATION_DATE',
      totals: {
        observedNet: '-437',
        candidateGross: '-437',
        candidateFee: '0',
        candidateNet: '-437',
        excludedNet: '0',
        unresolvedNet: '0'
      }
    });
    expect(draft.operations).toHaveLength(4);
    expect(draft.operations[0]).toMatchObject({
      listing: { symbol: 'XIC.TO', currency: 'CAD', assetSubClass: 'ETF' },
      existingProfileId: null,
      order: {
        type: 'BUY',
        date: '2026-01-02',
        currency: 'CAD',
        quantity: '10',
        unitPrice: '40',
        fee: '0',
        tax: '0'
      },
      gross: '-400',
      cash: {
        amount: '-400',
        fee: '0',
        operationDate: '2026-01-02',
        settlementDate: '2026-01-05'
      }
    });
    expect(
      draft.operations
        .filter((op) => op.order.date === '2026-01-03')
        .map((op) => op.order.quantity)
        .sort()
    ).toEqual(['2', '3']);
    expect(draft.operations[3]).toMatchObject({
      order: { type: 'SELL', quantity: '4', unitPrice: '42' },
      gross: '168',
      cash: { amount: '168', settlementDate: '2026-01-07' }
    });
    expect(draft.sameDayOrderUnverified).toEqual(['2026-01-03']);
    expect(new Set(draft.operations.map((op) => op.provenance.key)).size).toBe(
      4
    );
    const usd = buildQuestradeFinancialDraft(await preview(sample, 'USD'));
    expect(usd.operations).toHaveLength(1);
    expect(usd.operations[0]).toMatchObject({
      order: {
        type: 'BUY',
        currency: 'USD',
        quantity: '2',
        unitPrice: '410',
        fee: '4.95'
      },
      gross: '-820',
      cash: { amount: '-824.95', fee: '0' }
    });
    expect(usd.totals).toMatchObject({
      observedNet: '-824.95',
      candidateGross: '-820',
      candidateFee: '4.95',
      candidateNet: '-824.95'
    });
  });
  it('records source identity and dates but does not invent order IDs or output fingerprints', async () => {
    const selection = await preview(csv(buy));
    const row = selection.report.rows[0];
    const op = buildQuestradeFinancialDraft(selection).operations[0];
    expect(op.rowHash).toBe(row.rowHash);
    expect(op.provenance.key).toBe(
      'a9da334b51020c76cb5eba559d1aa8ab64843387cb79e4b7e8cbaef641ce606d'
    );
    expect(op.provenance).toEqual({
      key: questradeSourceKey('00000000', row.rowHash!),
      fingerprint: row.rowHash,
      cashReference: `broker:${questradeSourceKey('00000000', row.rowHash!)}`,
      details: {
        identitySource: 'ROW_HASH',
        orderIdentity: '',
        operationDate: '2026-01-02',
        valueDate: '2026-01-05',
        currency: 'CAD',
        sourceType: 'Buy',
        amount: '-400',
        originalAmount: '0',
        netAmount: '-400',
        commission: '0',
        sourceTimestamp: '2026-01-02',
        settlementTimestamp: '2026-01-05'
      }
    });
    expect(op.provenance).not.toHaveProperty('orderId');
    expect(op.provenance.details).not.toHaveProperty('outputFingerprint');
    expect(JSON.stringify(op)).not.toContain('00000000');
  });
  it('keeps stable identities across report reordering and overlapping subsets', async () => {
    const a = buildQuestradeFinancialDraft(await preview(sample));
    const b = buildQuestradeFinancialDraft(
      await preview(csv(sell, fill2, msft, buy, fill))
    );
    const c = buildQuestradeFinancialDraft(await preview(csv(fill2)));
    expect(b.operations.map((op) => op.provenance.key)).toEqual(
      a.operations.map((op) => op.provenance.key)
    );
    expect(a.operations.map((op) => op.provenance.key)).toContain(
      c.operations[0].provenance.key
    );
    expect(b.selectionDigest).not.toBe(a.selectionDigest);
  });
  it('keeps the original source account distinct even for identical trade economics', async () => {
    const a = buildQuestradeFinancialDraft(await preview(csv(buy)));
    const b = buildQuestradeFinancialDraft(
      await preview(csv(buy.replace('00000000', '00000001')))
    );
    expect(a.operations[0].provenance.key).not.toBe(
      b.operations[0].provenance.key
    );
  });
  it('retains a compatible existing profile without rewriting catalog metadata', async () => {
    const selection = await preview(csv(buy), 'CAD', {
      profiles: [
        {
          symbol: 'XIC.TO',
          status: 'VISIBLE',
          profile: {
            id: 'existing',
            symbol: 'XIC.TO',
            currency: 'CAD',
            assetClass: 'FIXED_INCOME',
            assetSubClass: 'ETF',
            isin: 'EXISTING-ISIN',
            isActive: true,
            updatedAt: '2025-01-01T00:00:00.000Z'
          }
        }
      ]
    });
    const original = JSON.stringify(selection);
    const draft = buildQuestradeFinancialDraft(selection);
    expect(draft.operations[0].existingProfileId).toBe('existing');
    expect(JSON.stringify(selection)).toBe(original);
    expect(draft.operations[0].order).not.toHaveProperty('isin');
  });
  it('keeps explicit unsupported exclusions visible without creating cash movements for them', async () => {
    const data = csv(buy, interest);
    const rowHash = new QuestradeAdapter().parse(data).rows[1].rowHash!;
    const draft = buildQuestradeFinancialDraft(
      await preview(data, 'CAD', { excluded: [rowHash] })
    );
    expect(draft.operations).toHaveLength(1);
    expect(draft.totals).toMatchObject({
      observedNet: '-403',
      candidateNet: '-400',
      excludedNet: '-3',
      unresolvedNet: '0'
    });
  });
  it('preserves fractional prices and quantities and uses net cash without duplicating commissions', async () => {
    const row = buy.replace(
      ',10,40,-400,0,-400,',
      ',0.125,41.23456789,-5.15,-0.03,-5.18,'
    );
    const draft = buildQuestradeFinancialDraft(await preview(csv(row)));
    expect(draft.operations[0]).toMatchObject({
      order: { quantity: '0.125', unitPrice: '41.23456789', fee: '0.03' },
      gross: '-5.15',
      cash: { amount: '-5.18', fee: '0' }
    });
  });
  it('subtracts the commission on a sale without changing positive order quantity', async () => {
    const row = sell.replace(',168,0,168,', ',168,-4.95,163.05,');
    const op = buildQuestradeFinancialDraft(await preview(csv(row)))
      .operations[0];
    expect(op).toMatchObject({
      order: { type: 'SELL', quantity: '4', unitPrice: '42', fee: '4.95' },
      cash: { amount: '163.05', fee: '0' }
    });
  });
  it('rejects a rounding tie when source net and the writer cash effect differ', async () => {
    const row = sell.replace(
      ',-4,42,168,0,168,',
      ',-1,0.005,0.01,-0.02,-0.01,'
    );
    const selection = await preview(csv(row));
    expect(selection.selection!.selectionComplete).toBe(true);
    expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
      'Source net differs from the order cash effect'
    );
  });
  it('accepts a half-cent buy when the net matches the writer rounding', async () => {
    const row = buy.replace(
      ',10,40,-400,0,-400,',
      ',1,0.005,-0.01,-0.01,-0.02,'
    );
    expect(
      buildQuestradeFinancialDraft(await preview(csv(row))).operations[0].cash
        .amount
    ).toBe('-0.02');
  });
  it('rejects source precision that the Float order model cannot preserve', async () => {
    const row = buy.replace(
      ',10,40,-400,0,-400,',
      ',9007199254740993,0.01,-90071992547409.93,0,-90071992547409.93,'
    );
    const selection = await preview(csv(row));
    expect(selection.selection!.selectionComplete).toBe(true);
    expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
      'numeric storage precision'
    );
  });
  it.each(['0.000000000001', '41.23456789', '9007199254740991', '0'])(
    'allows round-trip decimal storage of %s',
    (value) => {
      expect(questradeOrderNumber(value)).toBe(Number(value));
    }
  );
  it('retains source civil time and settlement time, sorting distinct intraday timestamps', async () => {
    const earlier = buy.replace(
      '2026-01-02,2026-01-05',
      '2026-01-02 09:00:00 AM,2026-01-05 03:00:00 PM'
    );
    const later = buy.replace(
      '2026-01-02,2026-01-05',
      '2026-01-02 10:00:00 AM,2026-01-05 03:00:00 PM'
    );
    const draft = buildQuestradeFinancialDraft(
      await preview(csv(later, earlier))
    );
    expect(draft.operations.map((op) => op.sourceTimestamp)).toEqual([
      '2026-01-02T09:00:00',
      '2026-01-02T10:00:00'
    ]);
    expect(draft.operations[0]).toMatchObject({
      order: { date: '2026-01-02' },
      settlementTimestamp: '2026-01-05T15:00:00',
      cash: { settlementDate: '2026-01-05' }
    });
    expect(draft.sameDayOrderUnverified).toEqual([]);
  });
  it('marks indistinguishable intraday times without collapsing distinct fills', async () => {
    const timestamp = '2026-01-03 09:00:00 AM';
    const draft = buildQuestradeFinancialDraft(
      await preview(
        csv(
          fill.replace('2026-01-03', timestamp),
          fill2.replace('2026-01-03', timestamp)
        )
      )
    );
    expect(draft.operations).toHaveLength(2);
    expect(draft.sameDayOrderUnverified).toEqual(['2026-01-03']);
  });
  it('refuses an unconfirmed instrument selection', async () => {
    const selection = await preview(csv(buy), 'CAD', { confirm: false });
    expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
      'Complete the Questrade selection'
    );
  });
  it.each([csv(buy, buy), csv(buy, interest)])(
    'refuses a selection with unresolved source rows',
    async (data) => {
      const selection = await preview(data);
      expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
        'Complete the Questrade selection'
      );
    }
  );
  it('refuses missing catalog evidence even if selection was marked complete', async () => {
    const selection = await preview(csv(buy));
    selection.selection!.catalog.length = 0;
    expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
      'catalog evidence is missing'
    );
  });
  it('refuses inconsistent totals instead of silently adjusting reconciliation', async () => {
    const selection = await preview(csv(buy));
    selection.selection!.totals.candidateNet = '-399';
    expect(() => buildQuestradeFinancialDraft(selection)).toThrow(
      'does not reconcile'
    );
  });
  it('does not mutate the source preview or share its listing object', async () => {
    const selection = await preview(csv(buy));
    const before = JSON.stringify(selection);
    const draft = buildQuestradeFinancialDraft(selection);
    draft.operations[0].listing.name = 'Changed locally';
    expect(JSON.stringify(selection)).toBe(before);
  });
});
