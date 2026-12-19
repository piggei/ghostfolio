import type {
  CashClassificationItem,
  ClassificationOrder
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';

import { verifyMwrFxSettlement } from './portfolio-mwr-fx-settlement';

function fixture() {
  const order: ClassificationOrder = {
    id: 'order-1',
    userId: 'user-1',
    accountId: 'account-1',
    accountUserId: 'user-1',
    date: '2025-01-02',
    currency: 'USD',
    symbolCurrency: 'USD',
    type: 'BUY',
    quantity: '10',
    unitPrice: '100',
    fee: '5',
    tax: '0',
    cashEventId: 'event-1'
  };

  const item: CashClassificationItem = {
    date: order.date,
    kind: 'internal',
    sources: {
      accountIds: ['account-1'],
      cashEventIds: ['event-1'],
      orderIds: ['order-1'],
      transferId: null,
      cashRevisions: []
    },
    cashChanges: [
      {
        accountId: 'account-1',
        currency: 'USD',
        amount: '-1005'
      }
    ],
    externalFlows: [{ currency: 'USD', amount: '0' }],
    costs: [
      {
        source: 'orderFee',
        currency: 'USD',
        amount: '5'
      }
    ],
    classification: 'complete',
    coverage: 'verified',
    reconciliation: 'none',
    issues: []
  };

  const orders = new Map([[order.id, order]]);

  return { order, item, orders };
}

describe('Portfolio MWR FX settlement verification', () => {
  it('certifies a USD purchase settled in USD', () => {
    const { item, orders } = fixture();

    expect(verifyMwrFxSettlement({ item, orders })).toBe('VERIFIED');
  });

  it('certifies separate trade and settlement evidence only with a verified link', () => {
    const { order, item, orders } = fixture();
    const deferredSettlement = {
      orderId: order.id,
      accountId: order.accountId!,
      currency: 'USD',
      amount: '-1005',
      tradeDate: order.date,
      settlementDate: '2025-01-04'
    };
    const trade = { ...item, cashChanges: [] };
    const settlement = {
      ...item,
      date: deferredSettlement.settlementDate,
      costs: []
    };
    expect(verifyMwrFxSettlement({ item: trade, orders })).toBe('UNVERIFIED');
    expect(verifyMwrFxSettlement({ item: settlement, orders })).toBe(
      'UNVERIFIED'
    );
    expect(
      verifyMwrFxSettlement({ item: trade, orders, deferredSettlement })
    ).toBe('VERIFIED');
    expect(
      verifyMwrFxSettlement({ item: settlement, orders, deferredSettlement })
    ).toBe('VERIFIED');
    expect(verifyMwrFxSettlement({ item, orders, deferredSettlement })).toBe(
      'UNVERIFIED'
    );
    expect(
      verifyMwrFxSettlement({
        item: { ...settlement, costs: item.costs },
        orders,
        deferredSettlement
      })
    ).toBe('UNVERIFIED');
    expect(
      verifyMwrFxSettlement({
        item: { ...settlement, date: '2025-01-03' },
        orders,
        deferredSettlement
      })
    ).toBe('UNVERIFIED');
    expect(
      verifyMwrFxSettlement({
        item: {
          ...settlement,
          cashChanges: [{ ...item.cashChanges[0], amount: '-1004' }]
        },
        orders,
        deferredSettlement
      })
    ).toBe('UNVERIFIED');
  });

  it('certifies a same-currency sale', () => {
    const { order, item, orders } = fixture();

    order.type = 'SELL';
    item.cashChanges[0].amount = '995';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('VERIFIED');
  });

  it('detects a foreign security settled in EUR', () => {
    const { order, item, orders } = fixture();

    order.currency = 'EUR';
    item.cashChanges[0].currency = 'EUR';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('CROSS_CURRENCY');
  });

  it('detects inconsistent order settlement currency', () => {
    const { item, orders } = fixture();

    item.cashChanges[0].currency = 'EUR';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('CROSS_CURRENCY');
  });

  it('certifies an inherited order currency with same-currency settlement', () => {
    const { order, item, orders } = fixture();
    order.currency = null;
    expect(verifyMwrFxSettlement({ item, orders })).toBe('VERIFIED');
    item.cashChanges[0].currency = 'EUR';
    expect(verifyMwrFxSettlement({ item, orders })).toBe('CROSS_CURRENCY');
  });

  it('rejects a missing effective order currency', () => {
    const { order, item, orders } = fixture();
    order.currency = null;
    order.symbolCurrency = '';
    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('certifies deferred settlement with inherited order currency', () => {
    const { order, item, orders } = fixture();
    order.currency = null;
    const deferredSettlement = {
      orderId: order.id,
      accountId: order.accountId!,
      currency: 'USD',
      amount: '-1005',
      tradeDate: order.date,
      settlementDate: '2025-01-04'
    };
    expect(
      verifyMwrFxSettlement({
        item: { ...item, cashChanges: [] },
        orders,
        deferredSettlement
      })
    ).toBe('VERIFIED');
    expect(
      verifyMwrFxSettlement({
        item: { ...item, date: deferredSettlement.settlementDate, costs: [] },
        orders,
        deferredSettlement
      })
    ).toBe('VERIFIED');
  });

  it('rejects an unknown order', () => {
    const { item } = fixture();

    expect(
      verifyMwrFxSettlement({
        item,
        orders: new Map()
      })
    ).toBe('UNVERIFIED');
  });

  it('rejects an order without a linked cash event', () => {
    const { order, item, orders } = fixture();

    order.cashEventId = null;

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects an inconsistent cash event relationship', () => {
    const { item, orders } = fixture();

    item.sources.cashEventIds = ['another-event'];

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects an inconsistent accounting date', () => {
    const { order, item, orders } = fixture();

    order.date = '2025-01-03';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects an inconsistent settlement account', () => {
    const { item, orders } = fixture();

    item.cashChanges[0].accountId = 'another-account';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects unavailable settlement coverage', () => {
    const { item, orders } = fixture();

    item.coverage = 'unavailable';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects unresolved reconciliation', () => {
    const { item, orders } = fixture();

    item.reconciliation = 'unresolved';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects costs in an unverified currency', () => {
    const { item, orders } = fixture();

    item.costs[0].currency = 'GBP';

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('rejects multiple settlement legs', () => {
    const { item, orders } = fixture();

    item.cashChanges.push({
      accountId: 'account-1',
      currency: 'USD',
      amount: '-5'
    });

    expect(verifyMwrFxSettlement({ item, orders })).toBe('UNVERIFIED');
  });

  it('does not mutate the accounting inputs', () => {
    const { order, item, orders } = fixture();

    const before = JSON.stringify({ order, item });

    verifyMwrFxSettlement({ item, orders });

    expect(JSON.stringify({ order, item })).toBe(before);
  });
});
