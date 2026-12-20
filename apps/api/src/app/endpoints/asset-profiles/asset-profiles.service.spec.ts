import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import { EnhancedAssetProfile } from '@ghostfolio/common/interfaces';

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AssetProfileSplit, DataSource, Prisma } from '@prisma/client';
import { StatusCodes } from 'http-status-codes';

import { AssetProfilesService } from './asset-profiles.service';

describe('AssetProfilesService', () => {
  let addSymbolProfile: jest.Mock;
  let assetProfilesService: AssetProfilesService;
  let deleteById: jest.Mock;
  let deleteMany: jest.Mock;
  let deleteManyMarketData: jest.Mock;
  let deleteManySymbolProfiles: jest.Mock;
  let emit: jest.Mock;
  let findMany: jest.Mock;
  let finished: jest.Mock;
  let gatherSymbol: jest.Mock;
  let schedulePendingSplitAdjustments: jest.Mock;
  let marketDataService: {
    isSplitCoordinationEnabled: boolean;
    deleteMany: jest.Mock;
    getLatest: jest.Mock;
    withSplitProfileMutation: jest.Mock;
    deleteCoordinatedProfileData: jest.Mock;
    captureSplitWriteFence: jest.Mock;
    withSplitWriteFence: jest.Mock;
    lockCoordinatedProfile: jest.Mock;
  };
  let getAssetProfiles: jest.Mock;
  let getBenchmarkAssetProfiles: jest.Mock;
  let invalidatePropertyCache: jest.Mock;
  let initializeFx: jest.Mock;
  let getByKey: jest.Mock;
  let getSymbolProfiles: jest.Mock;
  let getUserIdsBySymbolProfileId: jest.Mock;
  let transaction: jest.Mock;
  let upsert: jest.Mock;

  beforeEach(() => {
    addSymbolProfile = jest.fn();
    deleteById = jest.fn();
    deleteMany = jest.fn();
    deleteManyMarketData = jest.fn();
    deleteManySymbolProfiles = jest.fn();
    emit = jest.fn();
    findMany = jest.fn();
    finished = jest.fn().mockResolvedValue(undefined);
    gatherSymbol = jest.fn().mockResolvedValue([{ finished }]);
    schedulePendingSplitAdjustments = jest.fn().mockResolvedValue([]);
    marketDataService = {
      isSplitCoordinationEnabled: false,
      deleteMany,
      getLatest: jest.fn().mockResolvedValue(undefined),
      withSplitProfileMutation: jest.fn(({ write }) => write({})),
      deleteCoordinatedProfileData: jest.fn(),
      captureSplitWriteFence: jest.fn(),
      withSplitWriteFence: jest.fn(),
      lockCoordinatedProfile: jest.fn()
    };
    invalidatePropertyCache = jest.fn();
    initializeFx = jest.fn().mockResolvedValue(undefined);
    getAssetProfiles = jest.fn().mockResolvedValue({});
    getBenchmarkAssetProfiles = jest.fn().mockResolvedValue([]);
    getByKey = jest.fn().mockResolvedValue([]);
    getSymbolProfiles = jest.fn().mockResolvedValue([]);
    getUserIdsBySymbolProfileId = jest.fn().mockResolvedValue([]);
    transaction = jest.fn().mockResolvedValue([]);
    upsert = jest.fn();

    assetProfilesService = new AssetProfilesService(
      { getUserIdsBySymbolProfileId } as unknown as ActivitiesService,
      {
        deleteById,
        upsert
      } as unknown as AssetProfileSplitService,
      { getBenchmarkAssetProfiles } as unknown as BenchmarkService,
      {
        gatherSymbol,
        schedulePendingSplitAdjustments
      } as unknown as DataGatheringService,
      {
        getAssetProfiles,
        getDataProvider: jest.fn().mockReturnValue({
          getDataProviderInfo: jest.fn()
        })
      } as unknown as DataProviderService,
      { emitAsync: emit } as unknown as EventEmitter2,
      { initialize: initializeFx } as unknown as ExchangeRateDataService,
      marketDataService as unknown as MarketDataService,
      {
        $transaction: transaction,
        marketData: {
          count: jest.fn().mockResolvedValue(0),
          deleteMany: deleteManyMarketData
        },
        symbolProfile: {
          findMany,
          count: jest.fn().mockResolvedValue(0),
          deleteMany: deleteManySymbolProfiles
        }
      } as unknown as PrismaService,
      {
        getByKey,
        invalidateCache: invalidatePropertyCache
      } as unknown as PropertyService,
      {
        getSymbolProfiles,
        getAssetProfileUpdateInput: jest.fn().mockReturnValue({}),
        add: addSymbolProfile
      } as unknown as SymbolProfileService
    );
  });

  describe('coordinated split mutations', () => {
    const data = {
      dataSource: DataSource.YAHOO,
      date: new Date('2024-06-15T00:00:00Z'),
      denominator: 1,
      numerator: 2,
      symbol: 'AAPL',
      symbolProfileId: 'p'
    };

    beforeEach(() => {
      marketDataService.isSplitCoordinationEnabled = true;
    });

    it('schedules the committed generation without using the ordinary refresh', async () => {
      const split = {} as AssetProfileSplit;
      upsert.mockResolvedValue(split);
      schedulePendingSplitAdjustments.mockResolvedValue([{ finished }]);
      await expect(assetProfilesService.createSplit(data)).resolves.toBe(split);
      expect(upsert.mock.invocationCallOrder[0]).toBeLessThan(
        schedulePendingSplitAdjustments.mock.invocationCallOrder[0]
      );
      expect(marketDataService.withSplitProfileMutation).toHaveBeenCalledWith({
        identifier: { dataSource: data.dataSource, symbol: data.symbol },
        symbolProfileId: 'p',
        write: expect.any(Function)
      });
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({ symbolProfileId: 'p', transaction: {} })
      );
      expect(schedulePendingSplitAdjustments).toHaveBeenCalledWith({
        symbolProfileId: 'p'
      });
      expect(gatherSymbol).not.toHaveBeenCalled();
    });

    it('does not report a committed split as failed after a queue outage', async () => {
      const split = {} as AssetProfileSplit;
      upsert.mockResolvedValue(split);
      schedulePendingSplitAdjustments.mockRejectedValue(
        new Error('synthetic queue outage')
      );
      await expect(assetProfilesService.createSplit(data)).resolves.toBe(split);
      expect(gatherSymbol).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('rejects unsupported manual mutations before writing a split', async () => {
      await expect(
        assetProfilesService.createSplit({
          ...data,
          dataSource: DataSource.MANUAL
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        assetProfilesService.deleteSplit({
          dataSource: DataSource.RAPID_API,
          id: 's',
          symbol: data.symbol,
          symbolProfileId: 'p'
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(upsert).not.toHaveBeenCalled();
      expect(deleteById).not.toHaveBeenCalled();
    });

    it('schedules a new generation after deleting a supported split', async () => {
      deleteById.mockResolvedValue(true);
      await assetProfilesService.deleteSplit({
        dataSource: data.dataSource,
        id: 's',
        symbol: data.symbol,
        symbolProfileId: 'p'
      });
      expect(deleteById).toHaveBeenCalledWith({
        id: 's',
        symbolProfileId: 'p',
        transaction: {}
      });
      expect(schedulePendingSplitAdjustments).toHaveBeenCalledWith({
        symbolProfileId: 'p'
      });
      expect(gatherSymbol).not.toHaveBeenCalled();
    });
  });

  describe('addAssetProfile', () => {
    it.each([
      { currency: 'USD', dataSource: DataSource.MANUAL, symbol: 'GF_TEST' },
      { currency: 'USD', dataSource: DataSource.YAHOO, symbol: 'AAPL' }
    ])(
      'throws ConflictException when the asset profile of $symbol ($dataSource) exists already',
      async ({ currency, dataSource, symbol }) => {
        getAssetProfiles.mockResolvedValue({
          [getAssetProfileIdentifier({ dataSource, symbol })]: {
            currency,
            dataSource,
            symbol
          }
        });
        addSymbolProfile.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            clientVersion: '',
            code: 'P2002'
          })
        );

        await expect(
          assetProfilesService.addAssetProfile({ currency, dataSource, symbol })
        ).rejects.toMatchObject({
          message: `Asset profile of ${symbol} (${dataSource}) already exists`,
          status: StatusCodes.CONFLICT
        });

        expect(addSymbolProfile).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('createSplit', () => {
    it('upserts the split and refreshes the asset profile data', async () => {
      const split = {} as AssetProfileSplit;
      const data = {
        dataSource: DataSource.YAHOO,
        date: new Date('2024-06-15T18:30:00.000Z'),
        denominator: 1,
        numerator: 2,
        symbol: 'AAPL',
        symbolProfileId: 'profile-id'
      };
      upsert.mockResolvedValue(split);

      const result = await assetProfilesService.createSplit(data);

      expect(upsert).toHaveBeenCalledWith({
        date: data.date,
        denominator: data.denominator,
        numerator: data.numerator,
        symbolProfileId: data.symbolProfileId
      });
      expect(gatherSymbol).toHaveBeenCalledWith({
        dataSource: data.dataSource,
        force: true,
        symbol: data.symbol
      });
      expect(result).toBe(split);
    });

    it('invalidates portfolio snapshots for users holding the asset', async () => {
      upsert.mockResolvedValue({} as AssetProfileSplit);
      getUserIdsBySymbolProfileId.mockResolvedValue(['user-1', 'user-2']);

      await assetProfilesService.createSplit({
        dataSource: DataSource.YAHOO,
        date: new Date('2024-06-15T18:30:00.000Z'),
        denominator: 1,
        numerator: 2,
        symbol: 'AAPL',
        symbolProfileId: 'profile-id'
      });
      await flushPendingPromises();

      expect(getUserIdsBySymbolProfileId).toHaveBeenCalledWith('profile-id');
      expect(emit.mock.calls.map(([, event]) => event.getUserId())).toEqual([
        'user-1',
        'user-2'
      ]);
      expect(emit.mock.calls[0][0]).toBe(PortfolioChangedEvent.getName());
    });

    it('emits the events only once the market data has been gathered', async () => {
      let completeJob: (() => void) | undefined;

      finished.mockReturnValue(
        new Promise<void>((resolve) => {
          completeJob = resolve;
        })
      );
      upsert.mockResolvedValue({} as AssetProfileSplit);
      getUserIdsBySymbolProfileId.mockResolvedValue(['user-1']);

      await assetProfilesService.createSplit({
        dataSource: DataSource.YAHOO,
        date: new Date('2024-06-15T18:30:00.000Z'),
        denominator: 1,
        numerator: 2,
        symbol: 'AAPL',
        symbolProfileId: 'profile-id'
      });
      await flushPendingPromises();

      expect(emit).not.toHaveBeenCalled();

      completeJob?.();
      await flushPendingPromises();

      expect(emit.mock.calls.map(([, event]) => event.getUserId())).toEqual([
        'user-1'
      ]);
    });
  });

  it('awaits immediate invalidations for all affected users before gathering', async () => {
    let release: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    getUserIdsBySymbolProfileId.mockResolvedValue(['user-1', 'user-2']);
    emit.mockImplementationOnce(() => gate);
    const pending =
      assetProfilesService.gatherSymbolAndEmitPortfolioChangedEvents({
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        symbolProfileId: 'profile-id',
        withImmediateInvalidation: true
      });
    try {
      await flushPendingPromises();
      expect(emit).toHaveBeenCalledTimes(1);
      expect(gatherSymbol).not.toHaveBeenCalled();
    } finally {
      release();
      await pending;
    }
    await flushPendingPromises();
    expect(
      emit.mock.calls.slice(0, 2).map(([, event]) => event.getUserId())
    ).toEqual(['user-1', 'user-2']);
    expect(gatherSymbol).toHaveBeenCalledTimes(1);
  });

  describe('getAssetProfiles', () => {
    it('flags the asset profiles used by users with a subscription', async () => {
      findMany
        .mockResolvedValueOnce([
          createSymbolProfile({ activitiesCount: 2, id: 'profile-id-1' }),
          createSymbolProfile({ activitiesCount: 1, id: 'profile-id-2' }),
          createSymbolProfile({ activitiesCount: 0, id: 'profile-id-3' })
        ])
        .mockResolvedValueOnce([{ id: 'profile-id-1' }]);

      const { assetProfiles } = await assetProfilesService.getAssetProfiles({});

      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: ['profile-id-1', 'profile-id-2'] }
          })
        })
      );
      expect(
        assetProfiles.map(({ id, isUsedByUsersWithSubscription }) => {
          return { id, isUsedByUsersWithSubscription };
        })
      ).toEqual([
        { id: 'profile-id-1', isUsedByUsersWithSubscription: true },
        { id: 'profile-id-2', isUsedByUsersWithSubscription: false },
        { id: 'profile-id-3', isUsedByUsersWithSubscription: false }
      ]);
    });

    it('skips the subscription query when no asset profile has activities', async () => {
      findMany.mockResolvedValueOnce([
        createSymbolProfile({ activitiesCount: 0, id: 'profile-id-1' })
      ]);

      const { assetProfiles } = await assetProfilesService.getAssetProfiles({});

      expect(findMany).toHaveBeenCalledTimes(1);
      expect(assetProfiles[0].isUsedByUsersWithSubscription).toBe(false);
    });
  });

  describe('deleteProfileData', () => {
    const assetProfileIdentifier = {
      dataSource: DataSource.YAHOO,
      symbol: 'AAPL'
    };

    it.each([
      {
        activitiesCount: 0,
        description: 'is a benchmark',
        isBenchmark: true,
        watchedByCount: 0
      },
      {
        activitiesCount: 1,
        description: 'has activities',
        isBenchmark: false,
        watchedByCount: 0
      },
      {
        activitiesCount: 0,
        description: 'is on a watchlist',
        isBenchmark: false,
        watchedByCount: 1
      }
    ])(
      'refuses an asset profile that $description',
      async ({ activitiesCount, isBenchmark, watchedByCount }) => {
        getSymbolProfiles.mockResolvedValue([
          { activitiesCount, watchedByCount, id: 'profile-id', symbol: 'AAPL' }
        ]);
        getBenchmarkAssetProfiles.mockResolvedValue(
          isBenchmark ? [{ id: 'profile-id' }] : []
        );

        await expect(
          assetProfilesService.deleteProfileData(assetProfileIdentifier)
        ).rejects.toMatchObject({ status: StatusCodes.FORBIDDEN });

        expect(deleteMany).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
      }
    );

    it('does not misreport a committed custom currency removal when FX refresh fails', async () => {
      marketDataService.isSplitCoordinationEnabled = true;
      marketDataService.deleteCoordinatedProfileData.mockResolvedValue(true);
      initializeFx.mockRejectedValue(new Error('synthetic FX refresh failure'));
      await expect(
        assetProfilesService.deleteProfileData(assetProfileIdentifier)
      ).resolves.toBeUndefined();
      expect(
        marketDataService.deleteCoordinatedProfileData
      ).toHaveBeenCalledWith({
        identifier: assetProfileIdentifier,
        allowCustomCurrencyRemoval: true
      });
      expect(invalidatePropertyCache).toHaveBeenCalledTimes(1);
      expect(initializeFx).toHaveBeenCalledTimes(1);
      expect(
        marketDataService.deleteCoordinatedProfileData.mock
          .invocationCallOrder[0]
      ).toBeLessThan(invalidatePropertyCache.mock.invocationCallOrder[0]);
      expect(invalidatePropertyCache.mock.invocationCallOrder[0]).toBeLessThan(
        initializeFx.mock.invocationCallOrder[0]
      );
      expect(deleteMany).not.toHaveBeenCalled();
    });

    it('deletes an asset profile that can be deleted', async () => {
      deleteManyMarketData.mockReturnValue('marketDataOperation');
      deleteManySymbolProfiles.mockReturnValue('symbolProfileOperation');
      getSymbolProfiles.mockResolvedValue([
        {
          activitiesCount: 0,
          id: 'profile-id',
          symbol: 'AAPL',
          watchedByCount: 0
        }
      ]);

      await expect(
        assetProfilesService.deleteProfileData(assetProfileIdentifier)
      ).resolves.toBeUndefined();

      expect(deleteManyMarketData).toHaveBeenCalledWith({
        where: assetProfileIdentifier
      });
      expect(deleteManySymbolProfiles).toHaveBeenCalledWith({
        where: assetProfileIdentifier
      });
      expect(transaction).toHaveBeenCalledWith([
        'marketDataOperation',
        'symbolProfileOperation'
      ]);
    });

    it('deletes the market data of a currency pair without asset profile', async () => {
      const currencyPairIdentifier = {
        dataSource: DataSource.YAHOO,
        symbol: 'USDCHF'
      };

      deleteManyMarketData.mockReturnValue('marketDataOperation');
      deleteManySymbolProfiles.mockReturnValue('symbolProfileOperation');

      await expect(
        assetProfilesService.deleteProfileData(currencyPairIdentifier)
      ).resolves.toBeUndefined();

      expect(deleteManyMarketData).toHaveBeenCalledWith({
        where: currencyPairIdentifier
      });
      expect(deleteManySymbolProfiles).toHaveBeenCalledWith({
        where: currencyPairIdentifier
      });
      expect(transaction).toHaveBeenCalledWith([
        'marketDataOperation',
        'symbolProfileOperation'
      ]);
    });
  });

  describe('deleteSplit', () => {
    it('throws NotFoundException when the scoped split does not exist', async () => {
      deleteById.mockResolvedValue(false);

      await expect(
        assetProfilesService.deleteSplit({
          dataSource: DataSource.YAHOO,
          id: 'split-id',
          symbol: 'AAPL',
          symbolProfileId: 'profile-id'
        })
      ).rejects.toBeInstanceOf(NotFoundException);
      await flushPendingPromises();

      expect(gatherSymbol).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('deletes an existing split using its profile scope', async () => {
      deleteById.mockResolvedValue(true);
      getUserIdsBySymbolProfileId.mockResolvedValue(['user-1']);

      await expect(
        assetProfilesService.deleteSplit({
          dataSource: DataSource.YAHOO,
          id: 'split-id',
          symbol: 'AAPL',
          symbolProfileId: 'profile-id'
        })
      ).resolves.toBeUndefined();
      await flushPendingPromises();

      expect(deleteById).toHaveBeenCalledWith({
        id: 'split-id',
        symbolProfileId: 'profile-id'
      });
      expect(emit.mock.calls.map(([, event]) => event.getUserId())).toEqual([
        'user-1'
      ]);
      expect(gatherSymbol).toHaveBeenCalledWith({
        dataSource: DataSource.YAHOO,
        force: true,
        symbol: 'AAPL'
      });
    });
  });

  describe('patchAssetProfileData', () => {
    describe('coordinated ordinary metadata edits', () => {
      const identifier = { dataSource: DataSource.YAHOO, symbol: 'AAPL' };
      const fence = [
        {
          ...identifier,
          profileId: 'original',
          generation: null,
          seriesGeneration: null,
          pending: false
        }
      ];
      const update = jest.fn();
      const transaction = { symbolProfile: { update } };

      beforeEach(() => {
        update.mockReset();
        marketDataService.isSplitCoordinationEnabled = true;
        marketDataService.captureSplitWriteFence.mockResolvedValue(fence);
        marketDataService.withSplitWriteFence.mockImplementation(({ write }) =>
          write(transaction)
        );
        getSymbolProfiles.mockResolvedValue([
          { ...identifier, id: 'original' }
        ]);
      });

      it('writes and reads ordinary metadata by the fenced profile identity', async () => {
        await expect(
          assetProfilesService.patchAssetProfileData(identifier, {
            comment: 'edited'
          })
        ).resolves.toMatchObject({ id: 'original' });
        expect(marketDataService.withSplitWriteFence).toHaveBeenCalledWith({
          identifier,
          fence,
          write: expect.any(Function)
        });
        expect(marketDataService.lockCoordinatedProfile).toHaveBeenCalledWith(
          transaction,
          'original',
          identifier
        );
        expect(update).toHaveBeenCalledWith({
          where: { id: 'original' },
          data: expect.objectContaining({ comment: 'edited' })
        });
        expect(update.mock.calls[0][0].data).not.toHaveProperty('symbol');
        expect(update.mock.calls[0][0].data).not.toHaveProperty('dataSource');
        expect(getSymbolProfiles).toHaveBeenCalledWith(
          [identifier],
          transaction
        );
      });

      it('does not edit metadata when the captured profile is missing', async () => {
        marketDataService.captureSplitWriteFence.mockResolvedValue([
          { ...fence[0], profileId: null }
        ]);
        await expect(
          assetProfilesService.patchAssetProfileData(identifier, {
            comment: 'edited'
          })
        ).rejects.toMatchObject({ status: 404 });
        expect(marketDataService.withSplitWriteFence).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
      });

      it('does not edit metadata when the market fence is superseded', async () => {
        marketDataService.withSplitWriteFence.mockRejectedValue(
          new Error('superseded')
        );
        await expect(
          assetProfilesService.patchAssetProfileData(identifier, {
            comment: 'edited'
          })
        ).rejects.toThrow('superseded');
        expect(update).not.toHaveBeenCalled();
      });

      it('rejects an inconsistent final metadata read inside the transaction', async () => {
        getSymbolProfiles.mockResolvedValue([
          { ...identifier, id: 'replacement' }
        ]);
        await expect(
          assetProfilesService.patchAssetProfileData(identifier, {
            comment: 'edited'
          })
        ).rejects.toMatchObject({ status: 409 });
      });
    });

    it('throws ConflictException when an asset profile with the new identifier exists already', async () => {
      getSymbolProfiles.mockResolvedValue([
        { dataSource: DataSource.FINANCIAL_MODELING_PREP, symbol: 'AAPL' }
      ]);

      await expect(
        assetProfilesService.patchAssetProfileData(
          { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
          { dataSource: DataSource.FINANCIAL_MODELING_PREP, symbol: 'AAPL' }
        )
      ).rejects.toMatchObject({
        message:
          'An asset profile for AAPL (FINANCIAL_MODELING_PREP) exists already',
        status: StatusCodes.CONFLICT
      });

      expect(getSymbolProfiles).toHaveBeenCalledWith([
        { dataSource: DataSource.FINANCIAL_MODELING_PREP, symbol: 'AAPL' }
      ]);
    });
  });

  describe('updateAssetProfile', () => {
    const assetProfileIdentifier = {
      dataSource: DataSource.YAHOO,
      symbol: 'AAPL'
    };

    let patchAssetProfileData: jest.SpyInstance;

    beforeEach(() => {
      patchAssetProfileData = jest
        .spyOn(assetProfilesService, 'patchAssetProfileData')
        .mockResolvedValue(assetProfileIdentifier as EnhancedAssetProfile);
    });

    it('accepts other fields without dataSource and symbol', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          countries: [{ code: 'US', weight: 1 }]
        })
      ).resolves.toEqual(assetProfileIdentifier);

      expect(patchAssetProfileData).toHaveBeenCalledTimes(1);
    });

    it('accepts dataSource together with symbol', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: 'AAPL'
        })
      ).resolves.toEqual(assetProfileIdentifier);

      expect(patchAssetProfileData).toHaveBeenCalledTimes(1);
    });

    it('accepts the data source MANUAL without symbol', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: DataSource.MANUAL
        })
      ).resolves.toEqual(assetProfileIdentifier);

      expect(patchAssetProfileData).toHaveBeenCalledTimes(1);
    });

    it('refuses symbol without dataSource', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          symbol: 'AAPL2'
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(patchAssetProfileData).not.toHaveBeenCalled();
    });

    it('refuses a data source other than MANUAL without symbol', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: DataSource.FINANCIAL_MODELING_PREP
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(patchAssetProfileData).not.toHaveBeenCalled();
    });

    it('refuses an empty dataSource or symbol', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: null as unknown as DataSource,
          symbol: 'AAPL'
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: ''
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: null as unknown as string
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(patchAssetProfileData).not.toHaveBeenCalled();
    });

    it('refuses dataSource and symbol together with other fields', async () => {
      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          countries: [{ code: 'US', weight: 1 }],
          dataSource: DataSource.MANUAL
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          currency: 'EUR',
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: 'AAPL'
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(patchAssetProfileData).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the updated asset profile cannot be read', async () => {
      patchAssetProfileData.mockResolvedValue(undefined);

      await expect(
        assetProfilesService.updateAssetProfile(assetProfileIdentifier, {
          countries: [{ code: 'US', weight: 1 }]
        })
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

function createSymbolProfile({
  activitiesCount,
  id
}: {
  activitiesCount: number;
  id: string;
}) {
  return {
    id,
    _count: { activities: activitiesCount, watchedBy: 0 },
    activities: [],
    assetProfileOverrides: null,
    dataSource: DataSource.YAHOO,
    symbol: 'AAPL'
  };
}

function flushPendingPromises() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
