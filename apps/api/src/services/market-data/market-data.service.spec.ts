import {
  DEFAULT_CURRENCY,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import { parseDate } from '@ghostfolio/common/helper';

import { ConflictException } from '@nestjs/common';
import { DataSource, Prisma } from '@prisma/client';

import { ImportProfileBasis, MarketDataService } from './market-data.service';

describe('MarketDataService', () => {
  let marketDataService: MarketDataService;
  let prismaService: {
    $transaction: jest.Mock;
    marketData: {
      count: jest.Mock;
      createMany: jest.Mock;
      deleteMany: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      upsert: jest.Mock;
    };
  };

  beforeEach(() => {
    prismaService = {
      $transaction: jest.fn(),
      marketData: {
        count: jest.fn().mockResolvedValue(0),
        createMany: jest.fn(),
        deleteMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({})
      }
    };

    marketDataService = new MarketDataService(prismaService as any);
  });

  describe('import profile selection', () => {
    const basis: ImportProfileBasis = {
      dataSource: DataSource.MANUAL,
      symbol: 'import-symbol',
      profileId: 'original-profile',
      generation: 'split-generation',
      seriesGeneration: 'series-generation',
      pending: false,
      profileCurrency: 'EUR',
      profileIsin: 'XX0000000002',
      profileName: 'Imported instrument',
      profileUserId: 'owner'
    };
    const profile = {
      id: basis.profileId,
      currency: basis.profileCurrency,
      isin: basis.profileIsin,
      name: basis.profileName,
      userId: basis.profileUserId
    };

    function transaction(current = basis, stored = profile) {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
        symbolProfile: {
          findUniqueOrThrow: jest.fn().mockResolvedValue(stored)
        }
      };
      jest
        .spyOn(marketDataService, 'captureSplitWriteFence')
        .mockResolvedValue([current]);
      const lock = jest
        .spyOn(marketDataService, 'lockCoordinatedProfile')
        .mockResolvedValue(undefined);
      return { tx, lock };
    }

    it('locks the selected persistent identity before returning its metadata', async () => {
      const { tx, lock } = transaction();
      const result = await marketDataService.lockImportedProfiles(
        tx as never,
        [basis],
        'owner'
      );
      expect(result.get('MANUAL-import-symbol')).toEqual(profile);
      expect(lock).toHaveBeenCalledWith(tx, 'original-profile', basis);
      expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
        tx.symbolProfile.findUniqueOrThrow.mock.invocationCallOrder[0]
      );
    });

    it.each([
      { profileId: null },
      { profileId: 'replacement' },
      { generation: 'new-split' },
      { seriesGeneration: 'new-series' },
      { pending: true }
    ])(
      'rejects superseded basis %p before acquiring the profile row',
      async (changed) => {
        const { tx, lock } = transaction({ ...basis, ...changed });
        await expect(
          marketDataService.lockImportedProfiles(tx as never, [basis], 'owner')
        ).rejects.toBeInstanceOf(ConflictException);
        expect(lock).not.toHaveBeenCalled();
        expect(tx.symbolProfile.findUniqueOrThrow).not.toHaveBeenCalled();
      }
    );

    it.each([
      { currency: 'USD' },
      { isin: 'XX0000000003' },
      { name: 'Renamed custom instrument' },
      { userId: 'other-owner' }
    ])(
      'rejects changed metadata %p inside the transaction',
      async (changed) => {
        const { tx, lock } = transaction(basis, { ...profile, ...changed });
        await expect(
          marketDataService.lockImportedProfiles(tx as never, [basis], 'owner')
        ).rejects.toBeInstanceOf(ConflictException);
        expect(lock).toHaveBeenCalled();
      }
    );

    it('does not authorize an unchanged private profile for another user', async () => {
      const { tx } = transaction();
      await expect(
        marketDataService.lockImportedProfiles(
          tx as never,
          [basis],
          'other-owner'
        )
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects an originally absent destination that acquired an identity', async () => {
      const { tx } = transaction();
      await expect(
        marketDataService.lockImportedProfiles(
          tx as never,
          [
            {
              ...basis,
              profileId: null,
              generation: null,
              profileCurrency: null,
              profileIsin: null,
              profileName: null,
              profileUserId: null
            }
          ],
          'owner'
        )
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.symbolProfile.findUniqueOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('coordinated custom currency removal', () => {
    it('never removes a configured currency during automatic cleanup and updates prices and configuration in one explicit transaction', async () => {
      const identifier = {
        dataSource: DataSource.YAHOO,
        symbol: `${DEFAULT_CURRENCY}ZZZ`
      };
      const fence = [
        {
          ...identifier,
          profileId: null,
          generation: null,
          seriesGeneration: null,
          pending: false
        }
      ];
      jest
        .spyOn(marketDataService, 'captureSplitWriteFence')
        .mockResolvedValue(fence);
      const transaction = {
        $queryRaw: jest.fn(),
        marketData: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
        property: { update: jest.fn().mockResolvedValue({}) }
      };
      const prepare = () =>
        transaction.$queryRaw
          .mockResolvedValueOnce([{ locked: true }])
          .mockResolvedValueOnce([{ locked: '' }])
          .mockResolvedValueOnce([
            { key: PROPERTY_CURRENCIES, value: JSON.stringify(['ZZZ', 'YYY']) }
          ]);
      prismaService.$transaction.mockImplementation(async (write) =>
        write(transaction)
      );
      prepare();
      await expect(
        marketDataService.deleteCoordinatedProfileData({ identifier })
      ).resolves.toBe(false);
      expect(transaction.marketData.deleteMany).not.toHaveBeenCalled();
      expect(transaction.property.update).not.toHaveBeenCalled();
      expect(transaction.$queryRaw).toHaveBeenCalledTimes(3);
      prepare();
      await expect(
        marketDataService.deleteCoordinatedProfileData({
          identifier,
          allowCustomCurrencyRemoval: true
        })
      ).resolves.toBe(true);
      expect(transaction.marketData.deleteMany).toHaveBeenCalledWith({
        where: identifier
      });
      expect(transaction.property.update).toHaveBeenCalledWith({
        where: { key: PROPERTY_CURRENCIES },
        data: { value: JSON.stringify(['YYY']) }
      });
      expect(prismaService.marketData.deleteMany).not.toHaveBeenCalled();
      expect(
        transaction.$queryRaw.mock.calls.some(([sql]) =>
          sql.join('').includes('portfolio_snapshot_rotate_market_series')
        )
      ).toBe(true);
    });
  });

  it('preserves legacy deletion without entering the series coordination transaction', async () => {
    const identifier = { dataSource: DataSource.YAHOO, symbol: 'USDEUR' };
    prismaService.marketData.deleteMany.mockResolvedValue({ count: 2 });
    await expect(marketDataService.deleteMany(identifier)).resolves.toEqual({
      count: 2
    });
    expect(prismaService.marketData.deleteMany).toHaveBeenCalledWith({
      where: identifier
    });
    expect(prismaService.$transaction).not.toHaveBeenCalled();
  });

  describe('read methods', () => {
    it('uses the supplied transaction in get()', async () => {
      const expected = { marketPrice: 100 };
      const transaction = {
        marketData: {
          findFirst: jest.fn().mockResolvedValue(expected)
        }
      };

      const date = parseDate('2026-08-22');

      const result = await marketDataService.get({
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        date,
        transaction: transaction as never
      });

      expect(result).toBe(expected);
      expect(transaction.marketData.findFirst).toHaveBeenCalledWith({
        where: {
          dataSource: 'YAHOO',
          symbol: 'AAPL',
          date: new Date('2026-08-22T00:00:00.000Z')
        }
      });
      expect(prismaService.marketData.findFirst).not.toHaveBeenCalled();
    });

    it('uses PrismaService in get() when no transaction is supplied', async () => {
      const expected = { marketPrice: 100 };
      prismaService.marketData.findFirst.mockResolvedValue(expected);

      const date = parseDate('2026-08-22');

      const result = await marketDataService.get({
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        date
      });

      expect(result).toBe(expected);
      expect(prismaService.marketData.findFirst).toHaveBeenCalledWith({
        where: {
          dataSource: 'YAHOO',
          symbol: 'AAPL',
          date: new Date('2026-08-22T00:00:00.000Z')
        }
      });
    });

    it('uses the supplied transaction in getRange()', async () => {
      const expected = [{ marketPrice: 100 }];
      const transaction = {
        marketData: {
          findMany: jest.fn().mockResolvedValue(expected)
        }
      };

      const dateQuery = {
        gte: parseDate('2026-08-01'),
        lt: parseDate('2026-09-01')
      };

      const assetProfileIdentifiers = [
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ];

      const result = await marketDataService.getRange({
        assetProfileIdentifiers,
        dateQuery,
        skip: 10,
        take: 20,
        transaction: transaction as never
      });

      expect(result).toBe(expected);
      expect(transaction.marketData.findMany).toHaveBeenCalledWith({
        skip: 10,
        take: 20,
        orderBy: [{ date: 'asc' }, { symbol: 'asc' }],
        where: {
          date: dateQuery,
          OR: [{ dataSource: 'YAHOO', symbol: 'AAPL' }]
        }
      });
      expect(prismaService.marketData.findMany).not.toHaveBeenCalled();
    });

    it('uses PrismaService in getRange() when no transaction is supplied', async () => {
      const expected = [{ marketPrice: 100 }];
      prismaService.marketData.findMany.mockResolvedValue(expected);

      const dateQuery = {
        gte: parseDate('2026-08-01')
      };

      const assetProfileIdentifiers = [
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ];

      const result = await marketDataService.getRange({
        assetProfileIdentifiers,
        dateQuery
      });

      expect(result).toBe(expected);
      expect(prismaService.marketData.findMany).toHaveBeenCalledWith({
        orderBy: [{ date: 'asc' }, { symbol: 'asc' }],
        where: {
          date: dateQuery,
          OR: [{ dataSource: 'YAHOO', symbol: 'AAPL' }]
        }
      });
    });
  });

  describe('getRangeCount', () => {
    it('uses the supplied transaction', async () => {
      const transactionCount = jest.fn().mockResolvedValue(42);

      const transaction = {
        marketData: {
          count: transactionCount
        }
      };

      const dateQuery = {
        gte: parseDate('2026-08-01'),
        lt: parseDate('2026-09-01')
      };

      const assetProfileIdentifiers = [
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.MANUAL, symbol: 'MSFT' }
      ];

      const result = await marketDataService.getRangeCount({
        assetProfileIdentifiers,
        dateQuery,
        transaction: transaction as never
      });

      expect(result).toBe(42);
      expect(transactionCount).toHaveBeenCalledTimes(1);

      expect(transactionCount).toHaveBeenCalledWith({
        where: {
          date: dateQuery,
          OR: [
            { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
            { dataSource: DataSource.MANUAL, symbol: 'MSFT' }
          ]
        }
      });

      expect(prismaService.marketData.count).not.toHaveBeenCalled();
    });

    it('uses PrismaService when no transaction is supplied', async () => {
      prismaService.marketData.count.mockResolvedValue(17);

      const dateQuery = {
        gte: parseDate('2026-08-01'),
        lt: parseDate('2026-09-01')
      };

      const assetProfileIdentifiers = [
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ];

      const result = await marketDataService.getRangeCount({
        assetProfileIdentifiers,
        dateQuery
      });

      expect(result).toBe(17);

      expect(prismaService.marketData.count).toHaveBeenCalledWith({
        where: {
          date: dateQuery,
          OR: [{ dataSource: DataSource.YAHOO, symbol: 'AAPL' }]
        }
      });
    });
  });

  describe('updateMany', () => {
    it('does not drop isCarriedForward', async () => {
      prismaService.$transaction.mockImplementation((promises) => {
        return Promise.all(promises);
      });

      await marketDataService.updateMany({
        data: [
          {
            dataSource: 'YAHOO',
            date: parseDate('2026-08-22'),
            isCarriedForward: true,
            marketPrice: 100,
            state: 'CLOSE',
            symbol: 'AAPL'
          }
        ]
      });

      expect(prismaService.marketData.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ isCarriedForward: true }),
          update: expect.objectContaining({ isCarriedForward: true })
        })
      );
    });

    it('resets isCarriedForward if it is omitted by the caller', async () => {
      prismaService.$transaction.mockImplementation((promises) => {
        return Promise.all(promises);
      });

      await marketDataService.updateMany({
        data: [
          {
            dataSource: 'YAHOO',
            date: parseDate('2026-08-22'),
            marketPrice: 100,
            state: 'CLOSE',
            symbol: 'AAPL'
          }
        ]
      });

      expect(prismaService.marketData.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ isCarriedForward: false })
        })
      );
    });
  });

  describe('updateMany with market data to delete', () => {
    const data: Prisma.MarketDataUpdateInput[] = [
      {
        dataSource: 'MANUAL',
        date: new Date('2026-11-08T00:00:00.000Z'),
        marketPrice: 100,
        state: 'CLOSE',
        symbol: 'GF_TEST'
      }
    ];

    beforeEach(() => {
      prismaService.$transaction.mockImplementation((promises) => {
        return Promise.all(promises);
      });
      prismaService.marketData.deleteMany.mockResolvedValue({ count: 1 });
      prismaService.marketData.upsert.mockResolvedValue({ marketPrice: 100 });
    });

    it('deletes and updates in one transaction and returns the updated items', async () => {
      const whereToDelete: Prisma.MarketDataWhereInput = {
        dataSource: 'MANUAL',
        date: { in: [new Date('2026-11-07T23:00:00.000Z')] },
        symbol: 'GF_TEST'
      };

      await expect(
        marketDataService.updateMany({ data, whereToDelete })
      ).resolves.toEqual([{ marketPrice: 100 }]);

      expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(prismaService.$transaction.mock.calls[0][0]).toHaveLength(2);
      expect(prismaService.marketData.deleteMany).toHaveBeenCalledWith({
        where: whereToDelete
      });
    });

    it('does not delete anything by default', async () => {
      await expect(marketDataService.updateMany({ data })).resolves.toEqual([
        { marketPrice: 100 }
      ]);

      expect(prismaService.marketData.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('replaceForSymbol', () => {
    it('does not drop isCarriedForward', async () => {
      prismaService.$transaction.mockImplementation((callback) => {
        return callback(prismaService);
      });

      await marketDataService.replaceForSymbol({
        data: [
          {
            dataSource: 'YAHOO',
            date: parseDate('2026-08-21'),
            isCarriedForward: false,
            marketPrice: 100,
            state: 'CLOSE',
            symbol: 'AAPL'
          },
          {
            dataSource: 'YAHOO',
            date: parseDate('2026-08-22'),
            isCarriedForward: true,
            marketPrice: 100,
            state: 'CLOSE',
            symbol: 'AAPL'
          }
        ],
        dataSource: 'YAHOO',
        symbol: 'AAPL'
      });

      const { data } = prismaService.marketData.createMany.mock.calls[0][0];

      expect(data).toEqual([
        expect.objectContaining({ isCarriedForward: false }),
        expect.objectContaining({ isCarriedForward: true })
      ]);
    });
  });
});
