import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { AccountWithBalance } from '@ghostfolio/common/types';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Account, AccountBalance, Prisma } from '@prisma/client';

import { AccountService } from './account.service';

describe('AccountService', () => {
  describe('deleteAccount', () => {
    let service: AccountService;
    let deleteAccountMock: jest.Mock;
    let emitMock: jest.Mock;

    const where: Prisma.AccountWhereUniqueInput = {
      id_userId: {
        id: 'account-id',
        userId: 'user-id'
      }
    };

    const account = {
      id: 'account-id',
      userId: 'user-id'
    } as Account;

    beforeEach(() => {
      deleteAccountMock = jest.fn();
      emitMock = jest.fn().mockResolvedValue([]);

      service = Object.assign(Object.create(AccountService.prototype), {
        prismaService: {
          account: {
            delete: deleteAccountMock
          }
        },
        eventEmitter: {
          emitAsync: emitMock
        }
      }) as AccountService;
    });

    it('returns a conflict when a foreign key prevents account deletion', async () => {
      deleteAccountMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Foreign key constraint failed',
          {
            code: 'P2003',
            clientVersion: 'test'
          }
        )
      );

      let thrown: unknown;

      try {
        await service.deleteAccount(where);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ConflictException);
      expect((thrown as ConflictException).getStatus()).toBe(409);
      expect((thrown as Error).message).toContain(
        'still referenced by a cash transfer or another record'
      );
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('propagates errors other than foreign key violations', async () => {
      const error = new Error('Database unavailable');
      deleteAccountMock.mockRejectedValue(error);

      await expect(service.deleteAccount(where)).rejects.toBe(error);

      expect(emitMock).not.toHaveBeenCalled();
    });

    it('waits for invalidation after deletion without repeating the write', async () => {
      let release!: () => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      emitMock.mockImplementation(() => {
        started();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      deleteAccountMock.mockResolvedValue(account);
      let returned = false;
      const operation = service.deleteAccount(where).then((result) => {
        returned = true;
        return result;
      });
      await entered;
      expect(returned).toBe(false);
      release();
      await expect(operation).resolves.toBe(account);
      expect(deleteAccountMock).toHaveBeenCalledTimes(1);
    });

    it('preserves committed deletion on notification rejection', async () => {
      deleteAccountMock.mockResolvedValue(account);
      emitMock.mockRejectedValue(new Error('Redis unavailable'));
      await expect(service.deleteAccount(where)).resolves.toBe(account);
      expect(deleteAccountMock).toHaveBeenCalledTimes(1);
    });

    it('emits the portfolio change event after successful deletion', async () => {
      deleteAccountMock.mockResolvedValue(account);

      await expect(service.deleteAccount(where)).resolves.toBe(account);

      expect(deleteAccountMock).toHaveBeenCalledWith({ where });
      expect(emitMock).toHaveBeenCalledTimes(1);
      expect(emitMock).toHaveBeenCalledWith(
        PortfolioChangedEvent.getName(),
        expect.objectContaining({ userId: account.userId })
      );
    });
  });
});

function createAccountBalanceFixture(): AccountBalance {
  return {
    accountId: 'account-1',
    comment: null,
    createdAt: parseRequiredDate('2025-01-01'),
    date: parseRequiredDate('2025-06-10'),
    id: 'balance-1',
    isCashManagementProjection: false,
    updatedAt: parseRequiredDate('2025-01-01'),
    userId: 'user-1',
    value: 0
  };
}

function createAccountFixture(
  overrides: Partial<AccountWithBalance> = {}
): AccountWithBalance {
  return {
    balance: 1000,
    comment: null,
    createdAt: parseRequiredDate('2025-01-01'),
    currency: 'USD',
    id: 'account-1',
    name: 'Checking',
    platformId: null,
    updatedAt: parseRequiredDate('2025-01-01'),
    userId: 'user-1',
    ...overrides
  };
}

describe('AccountService', () => {
  let accountBalanceService: AccountBalanceService;
  let accountService: AccountService;
  let exchangeRateDataService: ExchangeRateDataService;

  beforeEach(() => {
    exchangeRateDataService = new ExchangeRateDataService(
      {} as DataProviderService,
      {} as MarketDataService,
      {} as PrismaService,
      {} as PropertyService
    );
    accountBalanceService = new AccountBalanceService(
      {} as EventEmitter2,
      exchangeRateDataService,
      {} as PrismaService
    );
    accountService = new AccountService(
      accountBalanceService,
      {} as EventEmitter2,
      exchangeRateDataService,
      {} as PrismaService,
      {} as TagService
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getCashDetails', () => {
    it('excludes accounts whose currency cannot be converted to base currency', async () => {
      jest.spyOn(accountService, 'accounts').mockResolvedValue([
        createAccountFixture({
          balance: 500,
          currency: 'IDR',
          id: 'account-idr'
        }),
        createAccountFixture({
          balance: 100,
          currency: 'USD',
          id: 'account-usd'
        })
      ]);
      jest
        .spyOn(exchangeRateDataService, 'toCurrency')
        .mockImplementation((value, fromCurrency, toCurrency) => {
          return fromCurrency === toCurrency ? value : undefined;
        });

      const result = await accountService.getCashDetails({
        currency: 'IDR',
        userId: 'user-1'
      });

      expect(result.balanceInBaseCurrency).toBe(500);
      expect(result.hasErrors).toBe(true);
    });
  });

  describe('updateAccountBalance', () => {
    it.each([undefined, NaN, Infinity, -Infinity])(
      'rejects an unavailable or invalid conversion (%s) without writing',
      async (converted) => {
        jest
          .spyOn(accountService, 'account')
          .mockResolvedValue(
            createAccountFixture({ currency: 'IDR', id: 'account-idr' })
          );
        jest
          .spyOn(exchangeRateDataService, 'toCurrencyAtDate')
          .mockResolvedValue(converted);
        const createOrUpdateSpy = jest
          .spyOn(accountBalanceService, 'createOrUpdateAccountBalance')
          .mockResolvedValue(createAccountBalanceFixture());

        await expect(
          accountService.updateAccountBalance({
            accountId: 'account-idr',
            amount: 100,
            currency: 'USD',
            date: parseRequiredDate('2025-06-10'),
            userId: 'user-1'
          })
        ).rejects.toThrow(BadRequestException);

        expect(createOrUpdateSpy).not.toHaveBeenCalled();
      }
    );
  });
});
