import { runBestEffortInBackground } from '@ghostfolio/api/helper/best-effort-background.helper';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import {
  readBenchmarkProperty,
  putSharedProperty
} from '@ghostfolio/api/services/property/property-coordination';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  CACHE_TTL_INFINITE,
  PROPERTY_BENCHMARKS
} from '@ghostfolio/common/config';
import {
  calculateBenchmarkTrend,
  getAssetProfileIdentifier,
  getStartOfUtcDate
} from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  Benchmark,
  BenchmarkProperty,
  BenchmarkResponse,
  EnhancedAssetProfile
} from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import {
  Injectable,
  Logger,
  ServiceUnavailableException
} from '@nestjs/common';
import { SymbolProfile } from '@prisma/client';
import { Big } from 'big.js';
import { addHours, isPast, subDays } from 'date-fns';
import { round, uniqBy } from 'lodash-es';
import ms from 'ms';
import { createHash } from 'node:crypto';

import { BenchmarkValue } from './interfaces/benchmark-value.interface';

type BenchmarkAssetProfile = Pick<
  EnhancedAssetProfile,
  'dataSource' | 'id' | 'name' | 'symbol'
>;

@Injectable()
export class BenchmarkService {
  private readonly logger = new Logger(BenchmarkService.name);

  private readonly CACHE_KEY_BENCHMARKS = 'BENCHMARKS';

  public constructor(
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly propertyService: PropertyService,
    private readonly redisCacheService: RedisCacheService,
    private readonly symbolProfileService: SymbolProfileService
  ) {}

  public calculateChangeInPercentage(baseValue: number, currentValue: number) {
    if (baseValue && currentValue) {
      return new Big(currentValue).div(baseValue).minus(1).toNumber();
    }

    return 0;
  }

  public async getBenchmarkTrends({
    dataSource,
    symbol
  }: AssetProfileIdentifier) {
    const historicalData = await this.marketDataService.marketDataItems({
      orderBy: {
        date: 'desc'
      },
      where: {
        dataSource,
        symbol,
        date: {
          gte: subDays(getStartOfUtcDate(new Date()), 400, { in: utc })
        }
      }
    });

    const fiftyDayAverage = calculateBenchmarkTrend({
      historicalData,
      days: 50
    });
    const twoHundredDayAverage = calculateBenchmarkTrend({
      historicalData,
      days: 200
    });

    return { trend50d: fiftyDayAverage, trend200d: twoHundredDayAverage };
  }

  public async getBenchmarks({
    enableSharing = false,
    useCache = true
  } = {}): Promise<BenchmarkResponse['benchmarks']> {
    if (this.marketDataService.isSplitCoordinationEnabled) {
      return this.getCoordinatedBenchmarks({ enableSharing, useCache });
    }
    if (useCache) {
      try {
        const cachedBenchmarkValue = await this.redisCacheService.get(
          this.CACHE_KEY_BENCHMARKS
        );

        if (cachedBenchmarkValue) {
          const { benchmarks, expiration }: BenchmarkValue =
            JSON.parse(cachedBenchmarkValue);

          this.logger.debug('Fetched benchmarks from cache');

          if (isPast(new Date(expiration))) {
            void runBestEffortInBackground(
              () =>
                this.calculateAndCacheBenchmarks({
                  enableSharing
                }),
              'Could not refresh cached benchmarks',
              BenchmarkService.name
            );
          }

          return benchmarks;
        }
      } catch {}
    }

    return this.calculateAndCacheBenchmarks({ enableSharing });
  }

  /** Use a bounded, versioned cache. A late publication can only write the
   * old identity; it cannot repopulate the namespace of a committed property
   * mutation. The actual profile list also distinguishes sharing and rename.
   * No property lock is held during provider or Redis calls. */
  private async captureBenchmarkBasis(enableSharing: boolean) {
    const [row] = await this.prismaService.$queryRaw<
      { revision: string; present: boolean }[]
    >`
      SELECT encode(sha256(convert_to(COALESCE(string_agg("token"::text, ',' ORDER BY "token"), ''), 'UTF8')), 'hex') AS revision,
        count(*) > 0 AS present
      FROM "PortfolioSnapshotRevision" WHERE "scope" = 'global'
    `;
    if (!row?.present || !/^[a-f0-9]{64}$/.test(row.revision)) {
      throw new ServiceUnavailableException('Benchmark revision unavailable');
    }
    const profiles = await this.getBenchmarkAssetProfiles({ enableSharing });
    const identity = [...profiles]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ dataSource, id, name, symbol }) => [
        id,
        dataSource,
        symbol,
        name
      ]);
    const key = `${this.CACHE_KEY_BENCHMARKS}:coordinated:v1:${createHash(
      'sha256'
    )
      .update(JSON.stringify([row.revision, enableSharing, identity]))
      .digest('hex')}`;
    return { key, profiles };
  }

  private async getCoordinatedBenchmarks({
    enableSharing,
    useCache
  }: {
    enableSharing: boolean;
    useCache: boolean;
  }): Promise<BenchmarkResponse['benchmarks']> {
    const basis = await this.captureBenchmarkBasis(enableSharing);
    let benchmarks: BenchmarkResponse['benchmarks'] | undefined;
    if (useCache) {
      try {
        const value = await this.redisCacheService.get(basis.key);
        if (value) {
          const parsed = JSON.parse(value) as BenchmarkValue;
          if (
            Array.isArray(parsed.benchmarks) &&
            Number.isFinite(parsed.expiration) &&
            !isPast(new Date(parsed.expiration))
          ) {
            benchmarks = parsed.benchmarks;
          }
        }
      } catch {
        /* Redis failure is a cache miss. */
      }
    }
    benchmarks ??= await this.calculateAndCacheBenchmarks({
      enableSharing,
      capturedProfiles: basis.profiles,
      coordinatedCacheKey: basis.key
    });
    if ((await this.captureBenchmarkBasis(enableSharing)).key !== basis.key) {
      throw new ServiceUnavailableException(
        'Benchmark configuration changed during request'
      );
    }
    return benchmarks;
  }

  public async getBenchmarkAssetProfiles({
    enableSharing = false
  } = {}): Promise<BenchmarkAssetProfile[]> {
    const benchmarks = this.marketDataService.isSplitCoordinationEnabled
      ? await readBenchmarkProperty(this.prismaService)
      : ((await this.propertyService.getByKey<BenchmarkProperty[]>(
          PROPERTY_BENCHMARKS
        )) ?? []);
    const symbolProfileIds: string[] = benchmarks
      .filter((benchmark) => {
        if (enableSharing) {
          return benchmark.enableSharing;
        }

        return true;
      })
      .map(({ symbolProfileId }) => {
        return symbolProfileId;
      });

    const assetProfiles =
      await this.symbolProfileService.getSymbolProfilesByIds(symbolProfileIds);

    return assetProfiles
      .map(({ dataSource, id, name, symbol }) => {
        return {
          dataSource,
          id,
          name,
          symbol
        };
      })
      .sort((a, b) => {
        return (a.name ?? '').localeCompare(b.name ?? '');
      });
  }

  public async addBenchmark({
    dataSource,
    symbol
  }: AssetProfileIdentifier): Promise<Partial<SymbolProfile> | null> {
    if (this.marketDataService.isSplitCoordinationEnabled) {
      return this.mutateCoordinatedBenchmark({ dataSource, symbol }, true);
    }
    const assetProfile = await this.prismaService.symbolProfile.findFirst({
      where: {
        dataSource,
        symbol
      }
    });

    if (!assetProfile) {
      return null;
    }

    const benchmarks = await this.getBenchmarksProperty();

    benchmarks.push({ symbolProfileId: assetProfile.id });

    await this.putBenchmarksProperty(uniqBy(benchmarks, 'symbolProfileId'));

    return {
      dataSource,
      symbol,
      id: assetProfile.id,
      name: assetProfile.name
    };
  }

  public async deleteBenchmark({
    dataSource,
    symbol
  }: AssetProfileIdentifier): Promise<Partial<SymbolProfile> | null> {
    if (this.marketDataService.isSplitCoordinationEnabled) {
      return this.mutateCoordinatedBenchmark({ dataSource, symbol }, false);
    }
    const assetProfile = await this.prismaService.symbolProfile.findFirst({
      where: {
        dataSource,
        symbol
      }
    });

    if (!assetProfile) {
      return null;
    }

    const benchmarks = await this.getBenchmarksProperty();

    await this.putBenchmarksProperty(
      benchmarks.filter((benchmark) => {
        return benchmark.symbolProfileId !== assetProfile.id;
      })
    );

    return {
      dataSource,
      symbol,
      id: assetProfile.id,
      name: assetProfile.name
    };
  }

  private async mutateCoordinatedBenchmark(
    { dataSource, symbol }: AssetProfileIdentifier,
    add: boolean
  ): Promise<Partial<SymbolProfile> | null> {
    const result = await this.propertyService.withSharedPropertyTransaction(
      async (prisma) => {
        const assetProfile = await prisma.symbolProfile.findUnique({
          where: { dataSource_symbol: { dataSource, symbol } }
        });
        if (!assetProfile) return null;
        const benchmarks = await readBenchmarkProperty(prisma);
        const updated = add
          ? uniqBy(
              [...benchmarks, { symbolProfileId: assetProfile.id }],
              'symbolProfileId'
            )
          : benchmarks.filter(
              ({ symbolProfileId }) => symbolProfileId !== assetProfile.id
            );
        await putSharedProperty(prisma, {
          key: PROPERTY_BENCHMARKS,
          value: JSON.stringify(updated)
        });
        return {
          dataSource,
          symbol,
          id: assetProfile.id,
          name: assetProfile.name
        };
      }
    );
    if (result) {
      try {
        await this.redisCacheService.remove(this.CACHE_KEY_BENCHMARKS);
      } catch (error) {
        this.logger.warn(
          `Benchmark mutation committed; cache cleanup failed: ${error.message}`
        );
      }
    }
    return result;
  }

  public getMarketCondition(
    aPerformanceInPercent: number
  ): Benchmark['marketCondition'] {
    const performanceInPercent = round(aPerformanceInPercent, 4);

    if (performanceInPercent >= 0) {
      return 'ALL_TIME_HIGH';
    } else if (performanceInPercent <= -0.2) {
      return 'BEAR_MARKET';
    } else {
      return 'NEUTRAL_MARKET';
    }
  }

  public getPerformancePercentFromAllTimeHigh(performancePercent: number) {
    const isAtAllTimeHigh = performancePercent >= 0;

    return isAtAllTimeHigh ? 0 : performancePercent;
  }

  public async isBenchmark(symbolProfileId: string): Promise<boolean> {
    const benchmarks = await this.getBenchmarksProperty();

    return benchmarks.some((benchmark) => {
      return benchmark.symbolProfileId === symbolProfileId;
    });
  }

  private async calculateAndCacheBenchmarks({
    enableSharing = false,
    capturedProfiles,
    coordinatedCacheKey
  }: {
    enableSharing?: boolean;
    capturedProfiles?: BenchmarkAssetProfile[];
    coordinatedCacheKey?: string;
  }): Promise<BenchmarkResponse['benchmarks']> {
    this.logger.debug('Calculate benchmarks');

    const benchmarkAssetProfiles =
      capturedProfiles ??
      (await this.getBenchmarkAssetProfiles({ enableSharing }));

    const promisesAllTimeHighs: ReturnType<
      typeof this.marketDataService.getMax
    >[] = [];
    const promisesBenchmarkTrends: ReturnType<
      typeof this.getBenchmarkTrends
    >[] = [];

    const quotes = await this.dataProviderService.getQuotes({
      items: benchmarkAssetProfiles.map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      }),
      requestTimeout: ms('30 seconds'),
      useCache: false
    });

    for (const { dataSource, symbol } of benchmarkAssetProfiles) {
      promisesAllTimeHighs.push(
        this.marketDataService.getMax({ dataSource, symbol })
      );
      promisesBenchmarkTrends.push(
        this.getBenchmarkTrends({ dataSource, symbol })
      );
    }

    const [allTimeHighs, benchmarkTrends] = await Promise.all([
      Promise.all(promisesAllTimeHighs),
      Promise.all(promisesBenchmarkTrends)
    ]);
    let storeInCache = true;

    const benchmarks = allTimeHighs.map((allTimeHigh, index) => {
      const { dataSource, symbol } = benchmarkAssetProfiles[index];
      const { marketPrice } =
        quotes[getAssetProfileIdentifier({ dataSource, symbol })] ?? {};

      let performancePercentFromAllTimeHigh = 0;

      if (allTimeHigh?.marketPrice && marketPrice) {
        performancePercentFromAllTimeHigh = this.calculateChangeInPercentage(
          allTimeHigh.marketPrice,
          marketPrice
        );
      } else {
        storeInCache = false;
      }

      return {
        dataSource: benchmarkAssetProfiles[index].dataSource,
        marketCondition: this.getMarketCondition(
          performancePercentFromAllTimeHigh
        ),
        name: benchmarkAssetProfiles[index].name,
        performances: {
          allTimeHigh: {
            date: allTimeHigh?.date,
            performancePercent: this.getPerformancePercentFromAllTimeHigh(
              performancePercentFromAllTimeHigh
            )
          }
        },
        symbol: benchmarkAssetProfiles[index].symbol,
        trend50d: benchmarkTrends[index].trend50d,
        trend200d: benchmarkTrends[index].trend200d
      };
    });

    if (storeInCache && (coordinatedCacheKey || !enableSharing)) {
      const expiration = addHours(new Date(), 2);
      const value = JSON.stringify({
        benchmarks,
        expiration: expiration.getTime()
      } as BenchmarkValue);
      if (coordinatedCacheKey) {
        try {
          // Bound the lifetime of obsolete identities and separate sharing.
          await this.redisCacheService.set(
            coordinatedCacheKey,
            value,
            ms('2 hours')
          );
        } catch (error) {
          this.logger.warn(
            `Benchmark cache publication failed: ${error.message}`
          );
        }
      } else {
        await this.redisCacheService.set(
          this.CACHE_KEY_BENCHMARKS,
          value,
          CACHE_TTL_INFINITE
        );
      }
    }

    return benchmarks;
  }

  private async getBenchmarksProperty(): Promise<BenchmarkProperty[]> {
    if (this.marketDataService.isSplitCoordinationEnabled) {
      return readBenchmarkProperty(this.prismaService);
    }
    return (
      (await this.propertyService.getByKey<BenchmarkProperty[]>(
        PROPERTY_BENCHMARKS,
        { skipCache: true }
      )) ?? []
    );
  }

  private async putBenchmarksProperty(benchmarks: BenchmarkProperty[]) {
    await this.propertyService.put({
      key: PROPERTY_BENCHMARKS,
      value: JSON.stringify(benchmarks)
    });

    await this.redisCacheService.remove(this.CACHE_KEY_BENCHMARKS);
  }
}
