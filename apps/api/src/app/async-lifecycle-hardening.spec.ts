import { ActivitiesController } from '@ghostfolio/api/app/endpoints/activities/activities.controller';
import { AdminController } from '@ghostfolio/api/app/endpoints/admin/admin.controller';
import { runBestEffortInBackground } from '@ghostfolio/api/helper/best-effort-background.helper';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { CronService } from '@ghostfolio/api/services/cron/cron.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ImportService } from '@ghostfolio/api/services/import/import.service';
import { ImportProfileBasis } from '@ghostfolio/api/services/market-data/market-data.service';
import { CreateOrderDto } from '@ghostfolio/common/dtos';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';

import { Logger } from '@nestjs/common';
import { DataSource } from '@prisma/client';

// Match the existing module tests: these unrelated AI SDKs are ESM.
jest.mock('@openrouter/ai-sdk-provider', () => ({}));
jest.mock('ai', () => ({}));

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// Fail quickly if optional work has accidentally become part of the primary
// response. The observer handles either outcome without swallowing the error
// subsequently returned to the test.
async function completeBeforeBackground<T>(request: Promise<T>): Promise<T> {
  let completed = false;
  const observe = request.then(
    () => {
      completed = true;
    },
    () => {
      completed = true;
    }
  );
  await nextTurn();
  expect(completed).toBe(true);
  await observe;
  return request;
}

const dateString = '2024-01-02T00:00:00.000Z';
const identifier = { dataSource: DataSource.YAHOO, symbol: 'AAPL' };
const profile = {
  ...identifier,
  id: 'profile-id',
  currency: 'USD',
  name: 'Apple'
};
const basis: ImportProfileBasis = {
  ...identifier,
  profileId: profile.id,
  generation: null,
  seriesGeneration: 'series-a',
  pending: false,
  profileCurrency: 'USD',
  profileIsin: null,
  profileName: profile.name,
  profileUserId: null
};

function activityDto(): CreateOrderDto {
  return {
    ...identifier,
    currency: 'USD',
    date: dateString,
    fee: 0,
    quantity: 1,
    tax: 0,
    type: 'BUY',
    unitPrice: 100
  };
}

function committedActivity() {
  return {
    id: 'order-id',
    userId: 'user-id',
    symbolProfileId: profile.id,
    SymbolProfile: profile,
    type: 'BUY',
    date: new Date(dateString)
  };
}

const adminCases = (
  ['gatherRecentMarketData', 'gatherMax', 'gatherSymbol'] as const
).flatMap((method) => [false, true].map((fails) => ({ method, fails })));
const cronCases = (
  ['runEveryDayAtFivePm', 'runEveryDayAtMidnight'] as const
).flatMap((method) => [false, true].map((fails) => ({ method, fails })));
const quoteCases = [false, true].flatMap((coordinated) =>
  [false, true].map((derivedFailure) => ({ coordinated, derivedFailure }))
);

describe('Async lifecycle hardening', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function expectLogged(message: string, error: Error, context: string) {
    expect(warn).toHaveBeenCalledWith(
      message,
      expect.stringContaining(error.message),
      context
    );
  }

  describe('Best-effort execution', () => {
    it('invokes work immediately and completes silently on success', async () => {
      const task = deferred();
      const operation = jest.fn(() => task.promise);
      const work = runBestEffortInBackground(
        operation,
        'background task',
        'Test'
      );
      expect(operation).toHaveBeenCalledTimes(1);
      task.resolve(undefined);
      await expect(work).resolves.toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    });

    it('handles synchronous exceptions without throwing into the caller', async () => {
      const error = new Error('synthetic synchronous outage');
      await expect(
        runBestEffortInBackground(
          () => {
            throw error;
          },
          'background task',
          'Test'
        )
      ).resolves.toBeUndefined();
      expectLogged('background task', error, 'Test');
    });

    it('handles a delayed rejection without an unhandled promise', async () => {
      const error = new Error('synthetic delayed outage');
      const task = deferred();
      const work = runBestEffortInBackground(
        () => task.promise,
        'background task',
        'Test'
      );
      task.reject(error);
      await expect(work).resolves.toBeUndefined();
      expectLogged('background task', error, 'Test');
    });

    it('does not serialize arbitrary non-Error rejection values into logs', async () => {
      await expect(
        runBestEffortInBackground(
          () => Promise.reject({ privatePayload: 'not for logs' }),
          'background task',
          'Test'
        )
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        'background task',
        'Non-Error rejection',
        'Test'
      );
    });
  });

  describe('Required administrative enqueue', () => {
    it.each(adminCases)(
      'awaits the real enqueue result: %j',
      async ({ method, fails }) => {
        const task = deferred();
        const error = new Error('synthetic admin queue outage');
        const gathering = {
          gatherRecentMarketData: jest.fn(),
          gatherMax: jest.fn(),
          gatherSymbol: jest.fn(),
          getActiveAssetProfileIdentifiers: jest.fn().mockResolvedValue([]),
          addJobsToQueue: jest.fn().mockResolvedValue([])
        };
        gathering[method].mockReturnValue(task.promise);
        const controller = new AdminController(
          {} as never,
          gathering as never,
          {} as never,
          {} as never
        );
        const request =
          method === 'gatherSymbol'
            ? controller.gatherSymbol(
                identifier.dataSource,
                identifier.symbol,
                undefined
              )
            : controller[method]();
        let completed = false;
        const observer = request.then(
          () => {
            completed = true;
          },
          () => {
            completed = true;
          }
        );
        await nextTurn();
        expect(gathering[method]).toHaveBeenCalledTimes(1);
        if (method === 'gatherMax') {
          expect(
            gathering.addJobsToQueue.mock.invocationCallOrder[0]
          ).toBeLessThan(gathering.gatherMax.mock.invocationCallOrder[0]);
        }
        if (method === 'gatherSymbol') {
          expect(gathering.gatherSymbol).toHaveBeenCalledWith({
            ...identifier,
            date: undefined
          });
        }
        expect(completed).toBe(false);
        if (fails) {
          task.reject(error);
          await expect(request).rejects.toBe(error);
        } else {
          task.resolve(undefined);
          await expect(request).resolves.toBeUndefined();
        }
        await observer;
      }
    );
  });

  describe('Scheduled operations', () => {
    function buildCron(enabled = true) {
      const tweetFearAndGreedIndex = jest.fn();
      const resetAnalytics = jest.fn();
      const service = new CronService(
        { get: jest.fn().mockReturnValue(enabled) } as never,
        {} as never,
        {} as never,
        {} as never,
        { tweetFearAndGreedIndex } as never,
        { resetAnalytics } as never,
        {} as never
      );
      return { service, tweetFearAndGreedIndex, resetAnalytics };
    }

    it.each(cronCases)(
      'waits for the scheduled operation: %j',
      async ({ method, fails }) => {
        const { service, tweetFearAndGreedIndex, resetAnalytics } = buildCron();
        const operation =
          method === 'runEveryDayAtFivePm'
            ? tweetFearAndGreedIndex
            : resetAnalytics;
        const task = deferred();
        const error = new Error('synthetic scheduled outage');
        operation.mockReturnValue(task.promise);
        const request = service[method]();
        let completed = false;
        const observer = request.then(
          () => {
            completed = true;
          },
          () => {
            completed = true;
          }
        );
        await nextTurn();
        expect(operation).toHaveBeenCalledTimes(1);
        expect(completed).toBe(false);
        if (fails) {
          task.reject(error);
          await expect(request).rejects.toBe(error);
        } else {
          task.resolve(undefined);
          await expect(request).resolves.toBeUndefined();
        }
        await observer;
      }
    );

    it('keeps both operations disabled when subscription support is disabled', async () => {
      const { service, tweetFearAndGreedIndex, resetAnalytics } =
        buildCron(false);
      await service.runEveryDayAtFivePm();
      await service.runEveryDayAtMidnight();
      expect(tweetFearAndGreedIndex).not.toHaveBeenCalled();
      expect(resetAnalytics).not.toHaveBeenCalled();
    });
  });

  describe('Quote cache publication', () => {
    function buildQuotes(coordinated: boolean, derivedFailure: boolean) {
      const root = { dataSource: DataSource.YAHOO, symbol: 'USDGBP' };
      const derived = { ...root, symbol: 'USDGBp' };
      const rootBasis = {
        ...root,
        profileId: null,
        generation: null,
        seriesGeneration: 'root-a',
        pending: false
      };
      const childBasis = {
        ...rootBasis,
        ...derived,
        seriesGeneration: 'child-a'
      };
      const task = deferred();
      const failPrefix = derivedFailure ? 'quote-USDGBp' : 'quote-USDGBP';
      const redis = {
        get: jest.fn().mockResolvedValue(undefined),
        getQuoteKey: jest.fn(
          ({ symbol }: { symbol: string }) => `quote-${symbol}`
        ),
        set: jest
          .fn()
          .mockImplementation((key: string) =>
            key.startsWith(failPrefix) ? task.promise : Promise.resolve()
          )
      };
      const market = {
        isSplitCoordinationEnabled: coordinated,
        captureSplitWriteFence: jest
          .fn()
          .mockResolvedValue([rootBasis, childBasis]),
        updateMany: jest.fn().mockResolvedValue(undefined)
      };
      const provider = {
        canHandle: jest.fn().mockReturnValue(true),
        getName: () => DataSource.YAHOO,
        getDataProviderInfo: () => ({ isPremium: false }),
        getQuotes: jest.fn().mockResolvedValue({
          USDGBP: {
            currency: 'GBP',
            dataSource: DataSource.YAHOO,
            marketPrice: 0.8,
            marketState: 'open'
          }
        })
      };
      const service = new DataProviderService(
        { get: jest.fn().mockReturnValue(60000) } as never,
        [provider as never],
        market as never,
        {} as never,
        {} as never,
        redis as never
      );
      return {
        service,
        root,
        derived,
        rootBasis,
        childBasis,
        task,
        redis,
        market
      };
    }

    it.each(quoteCases)(
      'preserves both quotes and intraday persistence on Redis rejection: %j',
      async ({ coordinated, derivedFailure }) => {
        const {
          service,
          root,
          derived,
          rootBasis,
          childBasis,
          task,
          redis,
          market
        } = buildQuotes(coordinated, derivedFailure);
        const result = await completeBeforeBackground(
          service.getQuotes({ items: [root], useCache: false })
        );
        expect(result[getAssetProfileIdentifier(root)].marketPrice).toBe(0.8);
        expect(result[getAssetProfileIdentifier(derived)].marketPrice).toBe(80);
        const rootKey = coordinated
          ? 'quote-USDGBP-split-basis-none-none-series-root-a'
          : 'quote-USDGBP';
        const derivedKey = coordinated
          ? 'quote-USDGBp-split-basis-none-none-series-child-a-root-split-basis-none-none-series-root-a'
          : 'quote-USDGBp';
        expect(redis.set).toHaveBeenCalledTimes(2);
        expect(redis.set).toHaveBeenCalledWith(
          rootKey,
          expect.any(String),
          60000
        );
        expect(redis.set).toHaveBeenCalledWith(
          derivedKey,
          expect.any(String),
          60000
        );
        expect(market.updateMany).toHaveBeenCalledTimes(1);
        expect(market.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.arrayContaining([
              expect.objectContaining({
                ...root,
                marketPrice: 0.8,
                state: 'INTRADAY'
              }),
              expect.objectContaining({
                ...derived,
                marketPrice: 80,
                state: 'INTRADAY'
              })
            ]),
            ...(coordinated
              ? {
                  writeFence: [rootBasis, childBasis],
                  skipSuperseded: true,
                  includeDerivedDependencies: true
                }
              : {})
          })
        );
        const error = new Error('synthetic Redis outage');
        task.reject(error);
        await nextTurn();
        expectLogged(
          derivedFailure
            ? 'Could not publish derived quote to Redis'
            : 'Could not publish quote to Redis',
          error,
          DataProviderService.name
        );
        expect(warn).toHaveBeenCalledTimes(1);
      }
    );

    it('does not start any Redis or intraday publication in read-only mode', async () => {
      const { service, root, derived, redis, market } = buildQuotes(true, true);
      const result = await service.getQuotes({
        items: [root],
        persistResults: false,
        useCache: false
      });
      expect(result[getAssetProfileIdentifier(root)].marketPrice).toBe(0.8);
      expect(result[getAssetProfileIdentifier(derived)].marketPrice).toBe(80);
      expect(redis.get).not.toHaveBeenCalled();
      expect(redis.getQuoteKey).not.toHaveBeenCalled();
      expect(redis.set).not.toHaveBeenCalled();
      expect(market.updateMany).not.toHaveBeenCalled();
      expect(market.captureSplitWriteFence).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('Activities service', () => {
    function buildActivities() {
      const activity = committedActivity();
      const create = jest.fn().mockResolvedValue(activity);
      const update = jest.fn().mockResolvedValue(activity);
      const addJobToQueue = jest.fn();
      const gatherSymbols = jest.fn();
      const emitAsync = jest.fn().mockResolvedValue([]);
      const service = new ActivitiesService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { addJobToQueue, gatherSymbols } as never,
        {} as never,
        { emit: jest.fn(), emitAsync } as never,
        {} as never,
        { isSplitCoordinationEnabled: false } as never,
        {
          order: { create, update },
          symbolProfile: {
            findUnique: jest.fn().mockResolvedValue({ currency: 'USD' })
          }
        } as never,
        {} as never,
        { validateTagIds: jest.fn().mockResolvedValue(undefined) } as never
      );
      const input: Parameters<ActivitiesService['createActivity']>[0] = {
        currency: 'USD',
        date: new Date(dateString),
        fee: 0,
        quantity: 1,
        type: 'BUY',
        unitPrice: 100,
        userId: 'user-id',
        user: { connect: { id: 'user-id' } },
        SymbolProfile: {
          connectOrCreate: {
            create: { ...identifier, currency: 'USD' },
            where: { dataSource_symbol: identifier }
          }
        }
      };
      return {
        service,
        activity,
        create,
        update,
        addJobToQueue,
        gatherSymbols,
        emitAsync,
        input
      };
    }

    it('does not block or lose a legacy creation when optional profile enqueue rejects', async () => {
      const { service, input, activity, create, addJobToQueue, emitAsync } =
        buildActivities();
      const task = deferred();
      addJobToQueue.mockReturnValue(task.promise);
      await expect(
        completeBeforeBackground(service.createActivity(input))
      ).resolves.toBe(activity);
      expect(addJobToQueue).toHaveBeenCalledTimes(1);
      expect(addJobToQueue.mock.invocationCallOrder[0]).toBeLessThan(
        create.mock.invocationCallOrder[0]
      );
      expect(emitAsync).toHaveBeenCalledTimes(1);
      const error = new Error('synthetic profile queue outage');
      task.reject(error);
      await nextTurn();
      expectLogged(
        'Could not enqueue asset profile gathering before activity creation',
        error,
        ActivitiesService.name
      );
    });

    it('does not block or lose an update when optional gathering rejects', async () => {
      const { service, activity, update, gatherSymbols, emitAsync } =
        buildActivities();
      const task = deferred();
      gatherSymbols.mockReturnValue(task.promise);
      const date = new Date(dateString);
      await expect(
        completeBeforeBackground(
          service.updateActivity({
            data: {
              currency: 'USD',
              date,
              type: 'BUY',
              SymbolProfile: { connect: { dataSource_symbol: identifier } }
            },
            originalDate: date,
            userId: 'user-id',
            where: { id: activity.id }
          })
        )
      ).resolves.toBe(activity);
      expect(gatherSymbols).toHaveBeenCalledWith(
        expect.objectContaining({
          dataGatheringItems: [{ ...identifier, date }]
        })
      );
      expect(gatherSymbols.mock.invocationCallOrder[0]).toBeLessThan(
        update.mock.invocationCallOrder[0]
      );
      expect(emitAsync).toHaveBeenCalledTimes(1);
      const error = new Error('synthetic historical queue outage');
      task.reject(error);
      await nextTurn();
      expectLogged(
        'Could not enqueue historical gathering before activity update',
        error,
        ActivitiesService.name
      );
    });

    it('still propagates a primary database failure', async () => {
      const { service, input, create, addJobToQueue, emitAsync } =
        buildActivities();
      const error = new Error('synthetic database outage');
      addJobToQueue.mockResolvedValue(undefined);
      create.mockRejectedValue(error);
      await expect(service.createActivity(input)).rejects.toBe(error);
      expect(emitAsync).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('Activity controller', () => {
    it('returns a committed activity while optional historical gathering is pending', async () => {
      const task = deferred();
      const activity = committedActivity();
      const createActivity = jest.fn().mockResolvedValue(activity);
      const gatherSymbols = jest.fn().mockReturnValue(task.promise);
      const controller = new ActivitiesController(
        { createActivity } as never,
        {} as never,
        {
          validateActivities: jest.fn().mockResolvedValue({
            [getAssetProfileIdentifier(identifier)]: profile
          })
        } as never,
        { gatherSymbols } as never,
        { getSymbolProfiles: jest.fn().mockResolvedValue([profile]) } as never
      );
      const response = await completeBeforeBackground(
        controller.createActivity(activityDto(), { userId: 'user-id' } as never)
      );
      expect(response).toMatchObject({
        id: activity.id,
        assetProfile: profile
      });
      expect(response).not.toHaveProperty('SymbolProfile');
      expect(gatherSymbols).toHaveBeenCalledWith(
        expect.objectContaining({
          dataGatheringItems: [{ ...identifier, date: activity.date }]
        })
      );
      expect(createActivity.mock.invocationCallOrder[0]).toBeLessThan(
        gatherSymbols.mock.invocationCallOrder[0]
      );
      const error = new Error('synthetic post-create queue outage');
      task.reject(error);
      await nextTurn();
      expectLogged(
        'Could not enqueue historical gathering after activity creation',
        error,
        ActivitiesController.name
      );
    });
  });

  describe('Import service', () => {
    function buildImport(coordinated: boolean) {
      const task = deferred();
      const createActivity = jest.fn().mockResolvedValue({
        ...committedActivity(),
        ...(coordinated ? { importedProfileBasis: basis } : {})
      });
      const gatherSymbols = jest.fn().mockReturnValue(task.promise);
      const captureImportProfileBases = jest.fn().mockResolvedValue([basis]);
      const configuration = {
        DATA_SOURCES_GHOSTFOLIO_DATA_PROVIDER: [],
        ENABLE_FEATURE_SUBSCRIPTION: false,
        MAX_ACTIVITIES_TO_IMPORT: Number.MAX_SAFE_INTEGER
      };
      const service = new ImportService(
        { accounts: jest.fn().mockResolvedValue([]) } as never,
        {
          createActivity,
          getActivities: jest
            .fn()
            .mockResolvedValue({ activities: [], count: 0 })
        } as never,
        {} as never,
        {
          get: (key: keyof typeof configuration) => configuration[key]
        } as never,
        { gatherSymbols } as never,
        {
          validateActivities: jest.fn().mockResolvedValue({
            [getAssetProfileIdentifier(identifier)]: profile
          })
        } as never,
        { toCurrencyAtDate: jest.fn().mockResolvedValue(100) } as never,
        {
          isSplitCoordinationEnabled: coordinated,
          captureImportProfileBases
        } as never,
        {} as never,
        {} as never,
        {} as never,
        { getTagsForUser: jest.fn().mockResolvedValue([]) } as never
      );
      const runImport = (isDryRun = false) =>
        service.import({
          accountsWithBalancesDto: [],
          activitiesDto: [activityDto()],
          assetProfilesWithMarketDataDto: [],
          platformsDto: [],
          tagsDto: [],
          isDryRun,
          user: {
            id: 'user-id',
            permissions: [],
            settings: { settings: { baseCurrency: 'USD' } }
          } as never
        });
      return {
        runImport,
        task,
        createActivity,
        gatherSymbols,
        captureImportProfileBases
      };
    }

    it.each([false, true])(
      'returns imported activities despite a later queue rejection (coordinated=%s)',
      async (coordinated) => {
        const {
          runImport,
          task,
          createActivity,
          gatherSymbols,
          captureImportProfileBases
        } = buildImport(coordinated);
        const result = await completeBeforeBackground(runImport());
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
          id: 'order-id',
          symbolProfileId: profile.id,
          assetProfile: identifier,
          value: 100,
          valueInBaseCurrency: 100
        });
        expect(createActivity).toHaveBeenCalledTimes(1);
        expect(gatherSymbols).toHaveBeenCalledWith(
          expect.objectContaining({
            dataGatheringItems: [
              {
                ...identifier,
                date: new Date(dateString),
                ...(coordinated ? { expectedProfileId: profile.id } : {})
              }
            ]
          })
        );
        expect(createActivity.mock.invocationCallOrder[0]).toBeLessThan(
          gatherSymbols.mock.invocationCallOrder[0]
        );
        if (coordinated) {
          expect(captureImportProfileBases).toHaveBeenCalledTimes(1);
          expect(createActivity).toHaveBeenCalledWith(
            expect.objectContaining({ expectedImportProfile: basis })
          );
        } else {
          expect(captureImportProfileBases).not.toHaveBeenCalled();
        }
        const error = new Error('synthetic post-import queue outage');
        task.reject(error);
        await nextTurn();
        expectLogged(
          'Could not enqueue historical gathering after import',
          error,
          ImportService.name
        );
      }
    );

    it('does not enqueue anything during a dry run', async () => {
      const {
        runImport,
        createActivity,
        gatherSymbols,
        captureImportProfileBases
      } = buildImport(true);
      await expect(runImport(true)).resolves.toHaveLength(1);
      expect(createActivity).not.toHaveBeenCalled();
      expect(gatherSymbols).not.toHaveBeenCalled();
      expect(captureImportProfileBases).not.toHaveBeenCalled();
    });
  });

  describe('Benchmark cache refresh', () => {
    function buildBenchmark(cached: boolean) {
      const benchmarks = [{ name: 'Cached benchmark' }];
      const service = new BenchmarkService(
        {} as never,
        { isSplitCoordinationEnabled: false } as never,
        {} as never,
        {} as never,
        {
          get: jest.fn().mockResolvedValue(
            cached
              ? JSON.stringify({
                  benchmarks,
                  expiration: '2024-01-01T00:00:00.000Z'
                })
              : undefined
          )
        } as never,
        {} as never
      );
      const getBenchmarkAssetProfiles = jest.spyOn(
        service,
        'getBenchmarkAssetProfiles'
      );
      return { service, benchmarks, getBenchmarkAssetProfiles };
    }

    it('serves the cached benchmark without waiting for a refresh that later fails', async () => {
      const { service, benchmarks, getBenchmarkAssetProfiles } =
        buildBenchmark(true);
      const task = deferred<never[]>();
      getBenchmarkAssetProfiles.mockReturnValue(task.promise);
      await expect(
        completeBeforeBackground(service.getBenchmarks())
      ).resolves.toEqual(benchmarks);
      expect(getBenchmarkAssetProfiles).toHaveBeenCalledTimes(1);
      const error = new Error('synthetic benchmark refresh outage');
      task.reject(error);
      await nextTurn();
      expectLogged(
        'Could not refresh cached benchmarks',
        error,
        BenchmarkService.name
      );
    });

    it('still propagates a failed calculation when there is no cached result', async () => {
      const { service, getBenchmarkAssetProfiles } = buildBenchmark(false);
      const error = new Error('synthetic cold benchmark outage');
      getBenchmarkAssetProfiles.mockRejectedValue(error);
      await expect(service.getBenchmarks()).rejects.toBe(error);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
