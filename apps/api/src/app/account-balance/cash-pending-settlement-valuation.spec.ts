import {
  classifyCashEvents,
  classifyCashEventsForValuation
} from './cash-event-classifier';
import type { CashClassificationInput } from './cash-event-classifier';

function fixture(): CashClassificationInput {
  return {
    userId: 'u',
    startDate: '2025-12-29',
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

describe('Cash classification with verified pending settlement valuation', () => {
  it.each([
    { type: 'BUY' as const, amount: '-103' },
    { type: 'SELL' as const, amount: '97' }
  ])(
    'certifies $type and recognizes its costs once at trade time',
    ({ type, amount }) => {
      const data = fixture();
      const input = {
        ...data,
        orders: [{ ...data.orders[0], type }],
        events: [{ ...data.events[0], value: amount }]
      };
      const before = JSON.stringify(input);
      const { classifications, pendingSettlementValuation } =
        classifyCashEventsForValuation(input, true);
      const trade = classifications.find(({ date }) => date === '2025-12-30')!;
      const settlement = classifications.find(
        ({ date }) => date === '2026-01-02'
      )!;
      expect(trade.items).toHaveLength(1);
      expect(trade.items[0]).toMatchObject({
        kind: 'internal',
        cashChanges: [],
        externalFlows: [{ currency: 'EUR', amount: '0' }],
        costs: [
          { source: 'orderFee', amount: '2' },
          { source: 'orderTax', amount: '1' }
        ]
      });
      expect(settlement.items).toHaveLength(1);
      expect(settlement.items[0]).toMatchObject({
        kind: 'internal',
        cashChanges: [{ accountId: 'a', currency: 'EUR', amount }],
        costs: [],
        externalFlows: [{ currency: 'EUR', amount: '0' }]
      });
      expect(
        classifications.every(
          ({ classification, coverage, reconciliation }) =>
            classification === 'complete' &&
            coverage === 'verified' &&
            reconciliation === 'none'
        )
      ).toBe(true);
      expect(pendingSettlementValuation.byDate.get('2025-12-29')).toEqual([]);
      expect(pendingSettlementValuation.byDate.get('2025-12-30')).toEqual([
        { currency: 'EUR', amount }
      ]);
      expect(pendingSettlementValuation.byDate.get('2026-01-01')).toEqual([
        { currency: 'EUR', amount }
      ]);
      expect(pendingSettlementValuation.byDate.get('2026-01-02')).toEqual([]);
      expect(JSON.stringify(input)).toBe(before);
      // Existing callers without a pending NAV must continue to fail closed.
      expect(
        classifyCashEvents(input).find(({ date }) => date === '2026-01-01')
          ?.externalFlows
      ).toBeNull();
    }
  );

  it('certifies inherited currency when all settlement evidence agrees', () => {
    const data = fixture();
    const result = classifyCashEventsForValuation(
      {
        ...data,
        orders: [{ ...data.orders[0], currency: null }]
      },
      true
    );

    expect(result.pendingSettlementValuation.verifiedByOrderId.size).toBe(1);
    expect(result.pendingSettlementValuation.byDate.get('2025-12-30')).toEqual([
      { currency: 'EUR', amount: '-103' }
    ]);
    expect(
      result.classifications.find(({ date }) => date === '2025-12-30')
        ?.externalFlows
    ).toEqual([{ currency: 'EUR', amount: '0' }]);
    expect(result.pendingSettlementValuation.byDate.get('2026-01-02')).toEqual(
      []
    );
  });

  it('retains the opening pending amount for a subinterval', () => {
    const input = {
      ...fixture(),
      startDate: '2025-12-31',
      endDate: '2026-01-01'
    };
    const result = classifyCashEventsForValuation(input, true);
    expect(
      result.classifications.every(
        ({ externalFlows }) => externalFlows !== null
      )
    ).toBe(true);
    expect(result.pendingSettlementValuation.byDate.get('2025-12-31')).toEqual([
      { currency: 'EUR', amount: '-103' }
    ]);
  });

  it('does not enable the trade when its valuation perimeter is unsupported', () => {
    const result = classifyCashEventsForValuation(fixture(), false);
    expect(result.pendingSettlementValuation.verifiedByOrderId.size).toBe(0);
    expect(
      result.pendingSettlementValuation.byDate.get('2026-01-01')
    ).toBeNull();
    expect(
      result.classifications.find(({ date }) => date === '2026-01-01')
        ?.externalFlows
    ).toBeNull();
  });

  it.each([
    'missing',
    'duplicate',
    'mismatch',
    'reverse',
    'symbol-currency',
    'missing-currency'
  ])('does not value %s evidence as zero', (scenario) => {
    const data = fixture();
    const order = data.orders[0];
    const event = data.events[0];
    const cases: Record<string, CashClassificationInput> = {
      missing: { ...data, events: [] },
      duplicate: { ...data, events: [event, { ...event, id: 'duplicate' }] },
      mismatch: { ...data, events: [{ ...event, value: '-104' }] },
      reverse: { ...data, events: [{ ...event, date: '2025-12-29' }] },
      'symbol-currency': {
        ...data,
        orders: [{ ...order, symbolCurrency: 'USD' }]
      },
      'missing-currency': {
        ...data,
        orders: [{ ...order, currency: null, symbolCurrency: '' }]
      }
    };
    const result = classifyCashEventsForValuation(cases[scenario], true);
    expect(result.pendingSettlementValuation.verifiedByOrderId.size).toBe(0);
    expect(
      result.pendingSettlementValuation.byDate.get('2025-12-30')
    ).toBeNull();
    expect(
      result.classifications.find(({ date }) => date === '2025-12-30')
        ?.externalFlows
    ).toBeNull();
  });

  it.each([true, false])(
    'fails closed across a reversed interval (valuation enabled: %s)',
    (enabled) => {
      const data = fixture();
      const input = {
        ...data,
        startDate: '2025-12-31',
        endDate: '2026-01-01',
        orders: [{ ...data.orders[0], date: '2026-01-10' }],
        events: [{ ...data.events[0], date: '2025-12-30' }]
      };
      const result = classifyCashEventsForValuation(input, enabled);
      expect(result.pendingSettlementValuation.verifiedByOrderId.size).toBe(0);
      expect([...result.pendingSettlementValuation.byDate.values()]).toEqual([
        null,
        null
      ]);
      expect(
        result.classifications.every(
          ({ externalFlows }) => externalFlows === null
        )
      ).toBe(true);
      expect(
        classifyCashEvents(input).every(
          ({ externalFlows }) => externalFlows === null
        )
      ).toBe(true);
      const excluded = classifyCashEventsForValuation(
        { ...input, accounts: [{ ...data.accounts[0], excluded: true }] },
        enabled
      );
      expect([...excluded.pendingSettlementValuation.byDate.values()]).toEqual([
        [],
        []
      ]);
      expect(
        excluded.classifications.every(
          ({ externalFlows }) => externalFlows !== null
        )
      ).toBe(true);
    }
  );

  it('never restores an unrelated unclassified event', () => {
    const data = fixture();
    const result = classifyCashEventsForValuation(
      {
        ...data,
        events: [
          ...data.events,
          {
            ...data.events[0],
            id: 'manual',
            orderId: null,
            date: '2026-01-01',
            value: '10'
          }
        ]
      },
      true
    );
    expect(result.pendingSettlementValuation.byDate.get('2026-01-01')).toEqual([
      { currency: 'EUR', amount: '-103' }
    ]);
    expect(
      result.classifications.find(({ date }) => date === '2026-01-01')
        ?.externalFlows
    ).toBeNull();
  });
});
