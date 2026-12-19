import type { CashClassificationInput } from './cash-event-classifier';
import { buildPendingSettlementIndex } from './pending-settlement-index';

function fixture(): CashClassificationInput {
  return {
    userId: 'u',
    startDate: '2025-12-31',
    endDate: '2026-01-03',
    accounts: [
      {
        id: 'a',
        userId: 'u',
        currency: 'EUR',
        excluded: false,
        cashState: {
          currency: 'EUR',
          openingDate: '2025-12-29',
          openingBalance: '1000',
          revision: 1,
          includeCashInPortfolio: true
        }
      }
    ],
    orders: [
      {
        id: 'o',
        userId: 'u',
        accountId: 'a',
        accountUserId: 'u',
        date: '2025-12-30',
        currency: 'EUR',
        symbolCurrency: 'EUR',
        type: 'BUY',
        quantity: '1',
        unitPrice: '100',
        fee: '2',
        tax: '1',
        cashEventId: 'e'
      }
    ],
    events: [
      {
        id: 'e',
        userId: 'u',
        accountId: 'a',
        date: '2026-01-02',
        sequence: 1,
        type: 'MOVEMENT',
        value: '-103',
        fee: '0',
        economicClassification: null,
        orderId: 'o',
        transferId: null,
        transferCounterpartyAccountId: null,
        transferCounterpartyMode: null,
        transferCounterpartyAmount: null,
        transferCounterpartyCurrency: null
      }
    ]
  };
}

describe('Pending settlement index', () => {
  it('carries a payable across the opening boundary and extinguishes it on settlement', () => {
    const input = fixture();
    const before = JSON.stringify(input);
    const index = buildPendingSettlementIndex(input);
    expect(index.rejectedOrderIds).toEqual([]);
    expect(index.verified).toHaveLength(1);
    expect([...index.byDate]).toEqual([
      ['2025-12-31', [{ currency: 'EUR', amount: '-103' }]],
      ['2026-01-01', [{ currency: 'EUR', amount: '-103' }]],
      ['2026-01-02', []],
      ['2026-01-03', []]
    ]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('carries a payable with inherited same-currency order settlement', () => {
    const input = fixture();
    input.orders[0].currency = null;
    const index = buildPendingSettlementIndex(input);
    expect(index.rejectedOrderIds).toEqual([]);
    expect(index.verified).toHaveLength(1);
    expect(index.byDate.get('2026-01-01')).toEqual([
      { currency: 'EUR', amount: '-103' }
    ]);
  });

  it('rejects inherited currency inconsistent with the cash account', () => {
    const input = fixture();
    input.orders[0].currency = null;
    input.orders[0].symbolCurrency = 'USD';
    const index = buildPendingSettlementIndex(input);
    expect(index.verified).toEqual([]);
    expect(index.rejectedOrderIds).toEqual(['o']);
  });

  it('carries a sale receivable net of costs', () => {
    const input = fixture();
    const index = buildPendingSettlementIndex({
      ...input,
      orders: [{ ...input.orders[0], type: 'SELL' }],
      events: [{ ...input.events[0], value: '97' }]
    });
    expect(index.byDate.get('2026-01-01')).toEqual([
      { currency: 'EUR', amount: '97' }
    ]);
  });

  it('preserves a settlement beyond the requested closing date', () => {
    const index = buildPendingSettlementIndex({
      ...fixture(),
      endDate: '2026-01-01'
    });
    expect(index.byDate.get('2026-01-01')).toEqual([
      { currency: 'EUR', amount: '-103' }
    ]);
  });

  it('does not carry an extinguished payable into a subsequent interval', () => {
    const index = buildPendingSettlementIndex({
      ...fixture(),
      startDate: '2026-01-03'
    });
    expect(index.verified).toEqual([]);
    expect(index.byDate.get('2026-01-03')).toEqual([]);
  });

  it.each([
    'missing',
    'duplicate',
    'mismatch',
    'fee',
    'currency',
    'reverse',
    'checkpoint'
  ])('rejects %s settlement evidence', (kind) => {
    const input = fixture();
    const event = input.events[0];
    const order = input.orders[0];
    const cases: Record<string, CashClassificationInput> = {
      missing: { ...input, events: [] },
      duplicate: { ...input, events: [event, { ...event, id: 'other' }] },
      mismatch: { ...input, events: [{ ...event, value: '-103.01' }] },
      fee: { ...input, events: [{ ...event, fee: '1' }] },
      currency: { ...input, orders: [{ ...order, currency: 'USD' }] },
      reverse: { ...input, events: [{ ...event, date: '2025-12-29' }] },
      checkpoint: { ...input, events: [{ ...event, type: 'CHECKPOINT' }] }
    };
    const index = buildPendingSettlementIndex(cases[kind]);
    expect(index.verified).toEqual([]);
    expect(index.rejectedOrderIds).toEqual(['o']);
  });

  it('rejects a future trade whose cash was booked before the interval', () => {
    const input = fixture();
    const index = buildPendingSettlementIndex({
      ...input,
      orders: [{ ...input.orders[0], date: '2026-01-10' }],
      events: [{ ...input.events[0], date: '2025-12-30' }]
    });
    expect(index.verified).toEqual([]);
    expect(index.rejectedOrderIds).toEqual(['o']);
  });

  it('does not include excluded accounts', () => {
    const input = fixture();
    const index = buildPendingSettlementIndex({
      ...input,
      accounts: [{ ...input.accounts[0], excluded: true }]
    });
    expect(index.verified).toEqual([]);
    expect(index.rejectedOrderIds).toEqual([]);
  });

  it('does not certify a deferred trade with excluded cash', () => {
    const input = fixture();
    const account = input.accounts[0];
    const index = buildPendingSettlementIndex({
      ...input,
      accounts: [
        {
          ...account,
          cashState: { ...account.cashState!, includeCashInPortfolio: false }
        }
      ]
    });
    expect(index.rejectedOrderIds).toEqual(['o']);
  });
});
