import type {
  CashClassificationInput,
  ClassificationCashEvent,
  ClassificationOrder
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';

import { scopeMwrClassificationInput } from './portfolio-mwr-snapshot-scope';

function order(id: string, date: string): ClassificationOrder {
  return {
    id,
    userId: 'user',
    accountId: 'account-a',
    accountUserId: 'user',
    date,
    currency: 'EUR',
    symbolCurrency: 'EUR',
    type: 'BUY',
    quantity: '1',
    unitPrice: '100',
    fee: '0',
    tax: '0',
    cashEventId: null
  };
}

function event(
  id: string,
  date: string,
  overrides: Partial<ClassificationCashEvent> = {}
): ClassificationCashEvent {
  return {
    id,
    userId: 'user',
    accountId: 'account-a',
    date,
    sequence: 1,
    type: 'MOVEMENT',
    value: '-100',
    fee: '0',
    economicClassification: null,
    orderId: null,
    transferId: null,
    transferCounterpartyAccountId: null,
    transferCounterpartyMode: null,
    transferCounterpartyAmount: null,
    transferCounterpartyCurrency: null,
    ...overrides
  };
}

function fixture(): CashClassificationInput {
  return {
    userId: 'user',
    startDate: '2024-01-01',
    endDate: '2026-12-31',
    accountIds: ['account-a'],
    accounts: [
      {
        id: 'account-a',
        userId: 'user',
        currency: 'EUR',
        excluded: false,
        cashState: {
          currency: 'EUR',
          openingDate: '2024-01-01',
          openingBalance: '1000',
          revision: 1,
          includeCashInPortfolio: true
        }
      },
      {
        id: 'account-b',
        userId: 'user',
        currency: 'USD',
        excluded: true,
        cashState: null
      }
    ],
    orders: [
      order('previous-order', '2024-12-31'),
      order('current-order', '2025-12-31'),
      order('unrelated-order', '2026-06-01')
    ],
    events: [
      event('previous-settlement', '2025-01-01', {
        orderId: 'previous-order'
      }),
      event('future-settlement', '2026-01-01', {
        orderId: 'current-order'
      }),
      event('transfer-a', '2025-12-31', {
        transferId: 'transfer'
      }),
      event('transfer-b', '2026-01-01', {
        transferId: 'transfer',
        accountId: 'account-b',
        value: '110'
      }),
      event('unrelated-event', '2026-06-01')
    ]
  };
}

function scope(input = fixture()) {
  return scopeMwrClassificationInput(input, '2025-01-01', '2025-12-31');
}

describe('MWR classification snapshot scope', () => {
  it('retains a pending trade when both dates are outside the interval', () => {
    const input = fixture();
    const pending = {
      ...order('pending', '2025-01-01'),
      cashEventId: 'pending-cash'
    };
    const result = scopeMwrClassificationInput(
      {
        ...input,
        orders: [...input.orders, pending],
        events: [
          ...input.events,
          event('pending-cash', '2025-01-04', { orderId: pending.id })
        ]
      },
      '2025-01-02',
      '2025-01-03'
    );
    expect(result.orders).toContainEqual(pending);
    expect(result.events.map(({ id }) => id)).toContain('pending-cash');
  });

  it('retains a reversed trade crossing a subinterval with neither endpoint inside', () => {
    const input = fixture();
    const reversed = {
      ...order('reverse', '2025-01-10'),
      cashEventId: 'reverse-cash'
    };
    const result = scopeMwrClassificationInput(
      {
        ...input,
        orders: [reversed],
        events: [event('reverse-cash', '2025-01-01', { orderId: reversed.id })]
      },
      '2025-01-03',
      '2025-01-04'
    );
    expect(result.orders).toEqual([reversed]);
    expect(result.events.map(({ id }) => id)).toEqual(['reverse-cash']);
  });

  it('preserves the requested interval and account scope', () => {
    const result = scope();

    expect(result.startDate).toBe('2025-01-01');
    expect(result.endDate).toBe('2025-12-31');
    expect(result.userId).toBe('user');
    expect(result.accountIds).toEqual(['account-a']);
  });

  it('preserves the complete account inventory', () => {
    const input = fixture();

    expect(scope(input).accounts).toEqual(input.accounts);
  });

  it('preserves orders linked across the opening boundary', () => {
    expect(scope().orders.map(({ id }) => id)).toContain('previous-order');
  });

  it('preserves settlements across the closing boundary', () => {
    expect(scope().events.map(({ id }) => id)).toContain('future-settlement');
  });

  it('preserves transfer counterparts in excluded accounts', () => {
    expect(scope().events.map(({ id }) => id)).toContain('transfer-b');
  });

  it('removes unrelated orders and events', () => {
    const result = scope();

    expect(result.orders.map(({ id }) => id).sort()).toEqual([
      'current-order',
      'previous-order'
    ]);

    expect(result.events.map(({ id }) => id).sort()).toEqual([
      'future-settlement',
      'previous-settlement',
      'transfer-a',
      'transfer-b'
    ]);
  });

  it('does not mutate the source acquisition', () => {
    const input = fixture();
    const before = JSON.stringify(input);

    scope(input);

    expect(JSON.stringify(input)).toBe(before);
  });

  it.each([
    ['2023-12-31', '2025-12-31'],
    ['2025-01-01', '2027-01-01'],
    ['2025-12-31', '2025-01-01'],
    ['2025-02-30', '2025-12-31'],
    ['invalid-date', '2025-12-31']
  ])('rejects invalid interval %s to %s', (start, end) => {
    expect(() => scopeMwrClassificationInput(fixture(), start, end)).toThrow(
      RangeError
    );
  });

  it('rejects duplicate source orders', () => {
    const input = fixture();

    expect(() =>
      scope({
        ...input,
        orders: [...input.orders, input.orders[0]]
      })
    ).toThrow(TypeError);
  });

  it('rejects duplicate source events', () => {
    const input = fixture();

    expect(() =>
      scope({
        ...input,
        events: [...input.events, input.events[0]]
      })
    ).toThrow(TypeError);
  });
});
