import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { Prisma } from '@prisma/client';

import { DailyCashPersistedReader } from './daily-cash-persisted-reader.service';

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const openingDate = '2026-11-18';
const scope = {
  userId: 'owner',
  startDate: '2026-11-16',
  endDate: '2026-12-19',
  baseCurrency: 'EUR'
};

function account(id = 'account') {
  return {
    id,
    currency: 'EUR',
    _count: { activities: 1, balances: 1 },
    cashState: {
      accountId: id,
      currency: 'EUR',
      includeCashInPortfolio: true,
      isAutomaticOpening: false,
      revision: 1,
      openingDate: date(openingDate),
      openingBalance: new Prisma.Decimal(0),
      events: [
        {
          date: date(openingDate),
          sequence: 1,
          type: 'MOVEMENT',
          value: new Prisma.Decimal(1000),
          fee: new Prisma.Decimal(0)
        }
      ]
    }
  };
}

function setup(accounts: unknown[] = [account()]) {
  const balance = jest.fn().mockResolvedValue(null);
  const oldOrder = jest.fn().mockResolvedValue(null);
  const boundaryOrders = jest.fn().mockResolvedValue([]);
  const transaction = {
    account: { findMany: jest.fn().mockResolvedValue(accounts) },
    accountBalance: { findFirst: balance },
    order: { findFirst: oldOrder, findMany: boundaryOrders }
  };
  const reader = new DailyCashPersistedReader({} as PrismaService);
  const read = (overrides: Partial<typeof scope> = {}) =>
    reader.read({
      ...scope,
      ...overrides,
      transaction: transaction as unknown as Prisma.TransactionClient
    });
  return { read, balance, oldOrder, boundaryOrders };
}

describe('C06 certified zero opening acquisition', () => {
  it('certifies the opening boundary without backfilling the persisted projection', async () => {
    const { read, balance, oldOrder, boundaryOrders } = setup();
    boundaryOrders.mockResolvedValue([
      { date: date(openingDate) },
      { date: new Date(2026, 10, 18, 12) }
    ]);
    const result = await read();
    expect(result.certifiedZeroOpeningDate).toBe(openingDate);
    expect(result.accounts[0].balances.slice(0, 3)).toEqual([
      {
        date: '2026-11-16',
        status: 'unavailable',
        balance: null,
        reason: 'no_opening_balance'
      },
      {
        date: '2026-11-17',
        status: 'unavailable',
        balance: null,
        reason: 'no_opening_balance'
      },
      { date: openingDate, status: 'available', balance: '1000' }
    ]);
    expect(balance).toHaveBeenCalledTimes(1);
    expect(oldOrder).toHaveBeenCalledTimes(1);
    expect(boundaryOrders).toHaveBeenCalledTimes(1);
    expect(balance).toHaveBeenCalledWith({
      where: {
        userId: scope.userId,
        accountId: { in: ['account'] },
        OR: [
          { date: { lt: date(openingDate) } },
          { date: date(openingDate), isCashManagementProjection: false }
        ]
      },
      select: { id: true }
    });
    expect(oldOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { userId: scope.userId, accountId: { in: ['account'] } },
            { accountUserId: scope.userId, accountId: { in: ['account'] } },
            {
              userId: scope.userId,
              OR: [{ accountId: null }, { accountUserId: null }]
            }
          ])
        })
      })
    );
  });

  it('rejects a surviving pre-opening balance', async () => {
    const { read, balance, oldOrder } = setup();
    balance.mockResolvedValue({ id: 'legacy-balance' });
    expect((await read()).certifiedZeroOpeningDate).toBeUndefined();
    expect(oldOrder).not.toHaveBeenCalled();
  });

  it('rejects older orders without loading their entire history', async () => {
    const { read, oldOrder, boundaryOrders } = setup();
    oldOrder.mockResolvedValue({ id: 'historical-order' });
    expect((await read()).certifiedZeroOpeningDate).toBeUndefined();
    expect(boundaryOrders).not.toHaveBeenCalled();
  });

  it('rejects a preceding accounting day near the UTC boundary', async () => {
    const { read, boundaryOrders } = setup();
    boundaryOrders.mockResolvedValue([{ date: date('2026-11-17') }]);
    expect((await read()).certifiedZeroOpeningDate).toBeUndefined();
  });

  it.each([
    'positive',
    'automatic',
    'excluded',
    'currency mismatch',
    'different date'
  ])('does not acquire opening evidence for %s', async (scenario) => {
    const a = account();
    const b = account('another-account');
    switch (scenario) {
      case 'positive':
        b.cashState.openingBalance = new Prisma.Decimal(100);
        break;
      case 'automatic':
        b.cashState.isAutomaticOpening = true;
        break;
      case 'excluded':
        b.cashState.includeCashInPortfolio = false;
        break;
      case 'currency mismatch':
        b.currency = 'USD';
        break;
      case 'different date':
        b.cashState.openingDate = date('2026-11-17');
        break;
    }
    const { read, balance } = setup([a, b]);
    expect((await read()).certifiedZeroOpeningDate).toBeUndefined();
    expect(balance).not.toHaveBeenCalled();
  });

  it('certifies multiple independently zero-opened accounts on the same day', async () => {
    const { read, balance } = setup([account(), account('second')]);
    expect((await read()).certifiedZeroOpeningDate).toBe(openingDate);
    expect(balance).toHaveBeenCalledTimes(1);
    expect(balance).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          accountId: { in: ['account', 'second'] }
        })
      })
    );
  });

  it.each(['2026-11-18', '2026-11-19'])(
    'does not query historical evidence for a range beginning %s',
    async (startDate) => {
      const { read, balance } = setup();
      expect(
        (await read({ startDate })).certifiedZeroOpeningDate
      ).toBeUndefined();
      expect(balance).not.toHaveBeenCalled();
    }
  );

  it('does not certify a boundary outside the end of the range', async () => {
    const { read, balance } = setup();
    expect(
      (await read({ endDate: '2026-11-17' })).certifiedZeroOpeningDate
    ).toBeUndefined();
    expect(balance).not.toHaveBeenCalled();
  });
});
