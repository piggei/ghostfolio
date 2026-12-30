import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { AccountBalanceService } from './account-balance.service';

describe('AccountBalanceService', () => {
  let accountBalanceService: AccountBalanceService;
  let exchangeRateDataService: ExchangeRateDataService;
  let findMany: jest.Mock;

  beforeEach(() => {
    findMany = jest.fn().mockResolvedValue([]);

    exchangeRateDataService = new ExchangeRateDataService(
      {} as DataProviderService,
      {} as MarketDataService,
      {} as PrismaService,
      {} as PropertyService
    );
    accountBalanceService = new AccountBalanceService(
      {} as EventEmitter2,
      exchangeRateDataService,
      {
        accountBalance: {
          findMany
        }
      } as unknown as PrismaService
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getAccountBalances', () => {
    it('leaves valueInBaseCurrency undefined when no exchange rate is available', async () => {
      findMany.mockResolvedValue([
        {
          account: { currency: 'USD', id: 'account-usd' },
          comment: null,
          date: parseRequiredDate('2025-06-08'),
          id: 'balance-1',
          value: 100
        }
      ]);
      jest
        .spyOn(exchangeRateDataService, 'toCurrency')
        .mockReturnValue(undefined);

      const result = await accountBalanceService.getAccountBalances({
        userCurrency: 'IDR',
        userId: 'user-1'
      });

      expect(result.balances).toEqual([
        expect.objectContaining({
          accountId: 'account-usd',
          value: 100,
          valueInBaseCurrency: undefined
        })
      ]);
    });
  });

  describe('getAccountBalanceItems', () => {
    it('uses 0 for balances whose valueInBaseCurrency is undefined so cash-only portfolios keep chart items', async () => {
      findMany.mockResolvedValue([
        {
          account: { currency: 'USD', id: 'account-usd' },
          comment: null,
          date: parseRequiredDate('2025-06-08'),
          id: 'balance-usd',
          value: 100
        }
      ]);
      jest
        .spyOn(exchangeRateDataService, 'toCurrency')
        .mockReturnValue(undefined);

      const items = await accountBalanceService.getAccountBalanceItems({
        userCurrency: 'IDR',
        userId: 'user-1'
      });

      expect(items).toEqual([{ date: '2025-06-08', value: 0 }]);
    });
  });
});

describe('AccountBalanceService post-commit notification', () => {
  const row = {
    accountId: 'account',
    userId: 'owner',
    date: new Date(),
    value: 10
  };
  const where = {
    accountId_userId_date: {
      accountId: row.accountId,
      userId: row.userId,
      date: row.date
    }
  };

  function setup() {
    const emitter = new EventEmitter2();
    const remove = jest.fn().mockResolvedValue(row);
    const upsert = jest.fn().mockResolvedValue(row);
    const service = new AccountBalanceService(emitter, null, {
      accountBalance: {
        findUnique: jest.fn().mockResolvedValue(row),
        delete: remove,
        upsert
      }
    } as never);
    return { emitter, remove, upsert, service };
  }

  it('awaits deletion notification and uses the persisted owner of a compound key', async () => {
    const { emitter, remove, service } = setup();
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const listener = jest.fn((event: PortfolioChangedEvent) => {
      expect(event.getUserId()).toBe(row.userId);
      expect(remove).toHaveBeenCalledTimes(1);
      started();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    emitter.on(PortfolioChangedEvent.getName(), listener);
    let returned = false;
    const operation = service.deleteAccountBalance(where).then((result) => {
      returned = true;
      return result;
    });
    await entered;
    expect(returned).toBe(false);
    release();
    await expect(operation).resolves.toBe(row);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not notify after a failed upsert', async () => {
    const { emitter, service, upsert } = setup();
    const listener = jest.fn();
    emitter.on(PortfolioChangedEvent.getName(), listener);
    upsert.mockRejectedValue(new Error('write failed'));
    await expect(
      service.createOrUpdateAccountBalance({
        accountId: row.accountId,
        userId: row.userId,
        balance: 10,
        date: '2026-01-01'
      })
    ).rejects.toThrow('write failed');
    expect(listener).not.toHaveBeenCalled();
  });
});
