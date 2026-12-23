import { isDataGatheringSupported } from '@ghostfolio/api/helper/data-source.helper';
import {
  compositionQuality,
  improvesComposition
} from '@ghostfolio/api/services/data-provider/data-enhancer/etf-composition/etf-composition.quality';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { DataEnhancerInterface } from '@ghostfolio/api/services/data-provider/interfaces/data-enhancer.interface';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import {
  MarketDataService,
  SplitWriteBasis,
  marketAcquisitionIdentifiers
} from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  DATA_GATHERING_QUEUE,
  DATA_GATHERING_QUEUE_PRIORITY_HIGH,
  DATA_GATHERING_QUEUE_PRIORITY_LOW,
  DATA_GATHERING_QUEUE_PRIORITY_MEDIUM,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  GATHER_HISTORICAL_MARKET_DATA_COOLDOWN_IN_MS,
  GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME,
  GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_OPTIONS,
  PROPERTY_BENCHMARKS
} from '@ghostfolio/common/config';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getStartOfUtcDate,
  getStartOfUtcDateOfYesterday
} from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  BenchmarkProperty
} from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import { InjectQueue } from '@nestjs/bull';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Job, JobOptions, Queue } from 'bull';
import {
  format,
  isBefore,
  min,
  subDays,
  subMilliseconds,
  subYears
} from 'date-fns';
import { isEmpty } from 'lodash-es';
import ms, { StringValue } from 'ms';
import { createHash } from 'node:crypto';

@Injectable()
export class DataGatheringService {
  private readonly logger = new Logger(DataGatheringService.name);

  public constructor(
    @Inject('DataEnhancers')
    private readonly dataEnhancers: DataEnhancerInterface[],
    @InjectQueue(DATA_GATHERING_QUEUE)
    private readonly dataGatheringQueue: Queue,
    private readonly dataProviderService: DataProviderService,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly propertyService: PropertyService,
    private readonly symbolProfileService: SymbolProfileService
  ) {}

  public async addJobToQueue({
    data,
    name,
    opts
  }: {
    data: any;
    name: string;
    opts?: JobOptions;
  }) {
    this.validateHistoricalJob(name, data);
    if (!this.marketDataService?.isSplitCoordinationEnabled) {
      return this.dataGatheringQueue.add(name, data, opts);
    }
    const [job] = await this.prepareJobs([{ data, name, opts }]);
    if (job) return this.dataGatheringQueue.add(job.name, job.data, job.opts);
  }

  public async addJobsToQueue(
    jobs: { data: any; name: string; opts?: JobOptions }[]
  ) {
    for (const { name, data } of jobs) this.validateHistoricalJob(name, data);
    if (!this.marketDataService?.isSplitCoordinationEnabled) {
      return this.dataGatheringQueue.addBulk(jobs);
    }
    const prepared = await this.prepareJobs(jobs);
    return prepared.length ? this.dataGatheringQueue.addBulk(prepared) : [];
  }

  private jobIdentity(
    jobId: string,
    basis: SplitWriteBasis,
    dependencies: SplitWriteBasis[] = []
  ): string {
    const identity = (item: SplitWriteBasis) => [
      item.dataSource,
      item.symbol,
      item.profileId,
      item.generation,
      item.seriesGeneration,
      item.pending
    ];
    const token = createHash('sha256')
      .update(
        JSON.stringify(
          dependencies.length
            ? [identity(basis), ...dependencies.map(identity)]
            : identity(basis)
        )
      )
      .digest('hex');
    return `${jobId}-basis-${token}`;
  }

  private async prepareJobs(
    jobs: { data: any; name: string; opts?: JobOptions }[]
  ) {
    if (!this.marketDataService?.isSplitCoordinationEnabled) return jobs;
    const ordinary = jobs.filter(
      ({ name, data }) =>
        name === GATHER_ASSET_PROFILE_PROCESS_JOB_NAME ||
        (name === GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME &&
          !data.splitAdjustment)
    );
    if (!ordinary.length) return jobs;
    const ordinaryJobs = new Set(ordinary);
    const identifiersFor = ({ name, data }: { name: string; data: any }) => {
      const identifier = { dataSource: data.dataSource, symbol: data.symbol };
      return name === GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME
        ? marketAcquisitionIdentifiers(identifier)
        : [identifier];
    };
    const bases = new Map(
      (
        await this.marketDataService.captureSplitWriteFence(
          ordinary.flatMap(identifiersFor)
        )
      ).map((basis) => [getAssetProfileIdentifier(basis), basis])
    );
    return jobs.flatMap((job) => {
      if (!ordinaryJobs.has(job)) return [job];
      const jobBases = identifiersFor(job).map((identifier) =>
        bases.get(getAssetProfileIdentifier(identifier))
      );
      if (
        !jobBases.every((item): item is SplitWriteBasis => item !== undefined)
      ) {
        return [];
      }
      const basis = jobBases[0];
      if (
        !basis ||
        jobBases.some(({ pending }) => pending) ||
        (job.data.writeFence &&
          (job.data.writeFence.length !== jobBases.length ||
            !jobBases.every((current) =>
              job.data.writeFence.some(
                (original: SplitWriteBasis) =>
                  original.dataSource === current.dataSource &&
                  original.symbol === current.symbol &&
                  original.profileId === current.profileId &&
                  original.generation === current.generation &&
                  original.seriesGeneration === current.seriesGeneration &&
                  !original.pending
              )
            ))) ||
        (job.name === GATHER_ASSET_PROFILE_PROCESS_JOB_NAME &&
          !basis.profileId) ||
        (job.data.expectedProfileId &&
          job.data.expectedProfileId !== basis.profileId)
      )
        return [];
      const data = { ...job.data };
      delete data.expectedProfileId;
      return [
        {
          ...job,
          data: { ...data, writeFence: jobBases },
          opts: {
            ...job.opts,
            ...(job.opts?.jobId
              ? {
                  jobId: this.jobIdentity(
                    String(job.opts.jobId),
                    basis,
                    jobBases.slice(1)
                  )
                }
              : {})
          }
        }
      ];
    });
  }

  public async gatherAssetProfiles(
    aAssetProfileIdentifiers?: DataGatheringItem[],
    writeFence?: readonly SplitWriteBasis[]
  ) {
    let assetProfileIdentifiers = aAssetProfileIdentifiers?.filter(
      (dataGatheringItem) => {
        return dataGatheringItem.dataSource !== 'MANUAL';
      }
    );

    assetProfileIdentifiers ??= await this.getActiveAssetProfileIdentifiers();

    if (this.marketDataService?.isSplitCoordinationEnabled) {
      const capturedFence =
        writeFence ??
        (await this.marketDataService.captureSplitWriteFence(
          assetProfileIdentifiers
        ));
      writeFence = capturedFence;
      assetProfileIdentifiers = assetProfileIdentifiers.filter((identifier) =>
        capturedFence.some(
          (basis) =>
            basis.dataSource === identifier.dataSource &&
            basis.symbol === identifier.symbol &&
            basis.profileId &&
            !basis.pending &&
            (!identifier.expectedProfileId ||
              identifier.expectedProfileId === basis.profileId)
        )
      );
    }

    if (assetProfileIdentifiers.length <= 0) {
      return;
    }

    const eligible = new Set(
      assetProfileIdentifiers.map(getAssetProfileIdentifier)
    );
    const assetProfiles = await this.dataProviderService.getAssetProfiles(
      assetProfileIdentifiers
    );
    const symbolProfiles = await this.symbolProfileService.getSymbolProfiles(
      assetProfileIdentifiers
    );

    for (const assetProfile of Object.values(assetProfiles)) {
      const { dataSource, symbol } = assetProfile;

      if (!dataSource || !symbol) {
        continue;
      }

      const symbolProfile = symbolProfiles.find(
        ({ symbol: symbolProfileSymbol, dataSource: profileDataSource }) => {
          return (
            symbolProfileSymbol === symbol && profileDataSource === dataSource
          );
        }
      );

      const symbolMapping = symbolProfile?.symbolMapping;

      let enhancedAssetProfile = symbolProfile
        ? {
            ...assetProfile,
            ...((symbolProfile.assetSubClass ?? assetProfile.assetSubClass) ===
            'ETF'
              ? {
                  isin: symbolProfile.isin ?? assetProfile.isin,
                  name: assetProfile.name ?? symbolProfile.name
                }
              : {}),
            assetClass: symbolProfile.assetClass ?? assetProfile.assetClass,
            assetSubClass:
              symbolProfile.assetSubClass ?? assetProfile.assetSubClass
          }
        : assetProfile;

      if (enhancedAssetProfile.assetSubClass === 'ETF') {
        for (const dimension of ['countries', 'sectors'] as const) {
          const saved = compositionQuality(
            symbolProfile?.[dimension],
            dimension
          );
          if (
            saved.valid &&
            !improvesComposition(
              symbolProfile?.[dimension],
              enhancedAssetProfile[dimension],
              dimension
            )
          ) {
            enhancedAssetProfile[dimension] = symbolProfile![
              dimension
            ] as unknown as (typeof enhancedAssetProfile)[typeof dimension];
          }
        }
      }

      for (const dataEnhancer of this.dataEnhancers) {
        try {
          const previous = { ...enhancedAssetProfile };
          enhancedAssetProfile = await dataEnhancer.enhance({
            response: enhancedAssetProfile,
            symbol: symbolMapping?.[dataEnhancer.getName()] ?? symbol
          });
          if (previous.assetSubClass === 'ETF') {
            // Preserve identity supplied by the profile. Missing identities may
            // only be assigned by the issuer flow after listing verification.
            if (
              ![
                'ISHARES',
                'VANGUARD',
                'XTRACKERS',
                'WISDOMTREE',
                'INVESCO',
                'AMUNDI'
              ].includes(dataEnhancer.getName())
            ) {
              enhancedAssetProfile.isin = previous.isin;
            }
            for (const dimension of ['countries', 'sectors'] as const) {
              const before = compositionQuality(previous[dimension], dimension);
              if (
                before.valid &&
                !improvesComposition(
                  previous[dimension],
                  enhancedAssetProfile[dimension],
                  dimension
                )
              ) {
                enhancedAssetProfile[dimension] = previous[dimension];
              }
            }
          }
        } catch (error) {
          this.logger.error(
            `Failed to enhance data for ${symbol} (${
              assetProfile.dataSource
            }) by ${dataEnhancer.getName()}`,
            error
          );
        }
      }

      const { assetClass, assetSubClass } = assetProfile;

      const {
        countries,
        currency,
        cusip,
        figi,
        figiComposite,
        figiShareClass,
        holdings,
        isin,
        name,
        sectors,
        url
      } = enhancedAssetProfile;

      try {
        const mutation: Prisma.SymbolProfileUpsertArgs = {
          create: {
            assetClass,
            assetSubClass,
            cusip,
            dataSource,
            figi,
            figiComposite,
            figiShareClass,
            isin,
            name,
            symbol,
            url,
            countries: countries ?? undefined,
            currency: currency ?? '',
            holdings: holdings ?? undefined,
            sectors: sectors ?? undefined
          },
          update: {
            assetClass,
            assetSubClass,
            currency,
            cusip,
            figi,
            figiComposite,
            figiShareClass,
            isin,
            name,
            url,
            // Keep the stored data if no list is available
            countries: isEmpty(countries)
              ? undefined
              : (countries ?? undefined),
            holdings: isEmpty(holdings) ? undefined : (holdings ?? undefined),
            sectors: isEmpty(sectors) ? undefined : (sectors ?? undefined)
          },
          where: {
            dataSource_symbol: {
              dataSource,
              symbol
            }
          }
        };
        if (this.marketDataService?.isSplitCoordinationEnabled) {
          const identifier = { dataSource, symbol };
          const basis = writeFence?.find(
            (item) => item.dataSource === dataSource && item.symbol === symbol
          );
          if (
            !basis?.profileId ||
            !eligible.has(getAssetProfileIdentifier(identifier))
          )
            continue;
          const profileId = basis.profileId;
          await this.marketDataService.withSplitWriteFence({
            identifier,
            fence: [basis],
            write: async (prisma) => {
              await this.marketDataService.lockCoordinatedProfile(
                prisma,
                profileId,
                identifier
              );
              await prisma.symbolProfile.update({
                where: { id: profileId },
                data: mutation.update
              });
            }
          });
        } else {
          await this.prismaService.symbolProfile.upsert(mutation);
        }
      } catch (error) {
        this.logger.error(`${symbol}: ${error?.meta?.cause}`, error);

        if (assetProfileIdentifiers.length === 1) {
          throw error;
        }
      }
    }
  }

  public async gatherHourlyMarketData() {
    try {
      await this.exchangeRateDataService.loadCurrencies();
    } catch (error) {
      this.logger.error('Could not gather exchange rates', error);
    }

    const assetProfileIdentifiers =
      await this.getHourlyAssetProfileIdentifiers();

    if (assetProfileIdentifiers.length <= 0) {
      return;
    }

    const date = getStartOfUtcDate(new Date());

    try {
      const writeFence = this.marketDataService?.isSplitCoordinationEnabled
        ? await this.marketDataService.captureSplitWriteFence(
            assetProfileIdentifiers.flatMap(marketAcquisitionIdentifiers)
          )
        : undefined;
      const quotes = await this.dataProviderService.getQuotes({
        items: assetProfileIdentifiers,
        useCache: false
      });

      const data: Prisma.MarketDataUpdateInput[] = [];

      for (const { dataSource, symbol } of assetProfileIdentifiers) {
        const quote = quotes[getAssetProfileIdentifier({ dataSource, symbol })];

        if (!quote?.marketPrice) {
          continue;
        }

        data.push({
          dataSource,
          date,
          symbol,
          marketPrice: quote.marketPrice,
          state: 'INTRADAY'
        });
      }

      await this.marketDataService.updateMany({
        data,
        ...(writeFence
          ? {
              writeFence,
              skipSuperseded: true,
              includeDerivedDependencies: true
            }
          : {})
      });
    } catch (error) {
      this.logger.error('Could not gather hourly market data', error);
    }
  }

  public async gatherMax() {
    const dataGatheringItems = await this.getSymbolsMax();
    await this.gatherSymbols({
      dataGatheringItems,
      priority: DATA_GATHERING_QUEUE_PRIORITY_LOW
    });
  }

  public async gatherRecentMarketData() {
    await this.dataGatheringQueue.clean(
      GATHER_HISTORICAL_MARKET_DATA_COOLDOWN_IN_MS,
      'completed'
    );

    const removeOnComplete = {
      age: GATHER_HISTORICAL_MARKET_DATA_COOLDOWN_IN_MS / 1000
    };

    const assetProfileIdentifiersWithRecentMarketData =
      await this.getAssetProfileIdentifiersWithRecentMarketData();

    await this.gatherSymbols({
      removeOnComplete,
      dataGatheringItems: this.getCurrencies7D({
        assetProfileIdentifiersWithRecentMarketData
      }),
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
    });

    await this.gatherSymbols({
      removeOnComplete,
      dataGatheringItems: await this.getSymbols7D({
        assetProfileIdentifiersWithRecentMarketData,
        withUserSubscription: true
      }),
      priority: DATA_GATHERING_QUEUE_PRIORITY_MEDIUM
    });

    await this.gatherSymbols({
      removeOnComplete,
      dataGatheringItems: await this.getSymbols7D({
        assetProfileIdentifiersWithRecentMarketData,
        withUserSubscription: false
      }),
      priority: DATA_GATHERING_QUEUE_PRIORITY_LOW
    });
  }

  public async gatherSymbol({
    dataSource,
    date,
    force = true,
    removeOnComplete,
    symbol
  }: DataGatheringItem & {
    removeOnComplete?: JobOptions['removeOnComplete'];
  }) {
    const dataGatheringItems = (await this.getSymbolsMax())
      .filter((dataGatheringItem) => {
        return (
          dataGatheringItem.dataSource === dataSource &&
          dataGatheringItem.symbol === symbol
        );
      })
      .map((item) => ({
        ...item,
        date: date ?? item.date
      }));

    return this.gatherSymbols({
      dataGatheringItems,
      force,
      removeOnComplete,
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
    });
  }

  /** Queue an explicitly identified split adjustment, without reusing ordinary jobs. */
  public async gatherSplitAdjustment({
    dataSource,
    date,
    generation,
    symbol,
    symbolProfileId
  }: AssetProfileIdentifier & {
    date: Date;
    generation: string;
    symbolProfileId: string;
  }): Promise<Job[]> {
    if (dataSource === 'MANUAL' || dataSource === 'RAPID_API') {
      throw new Error('Unsupported split adjustment provider');
    }

    return this.gatherSymbols({
      dataGatheringItems: [
        {
          dataSource,
          date,
          splitAdjustment: { generation, symbolProfileId },
          symbol
        }
      ],
      force: true,
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
    });
  }

  /** Claim a bounded batch durably; a failed enqueue becomes eligible again. */
  public async schedulePendingSplitAdjustments({
    symbolProfileId,
    limit = 32
  }: {
    symbolProfileId?: string;
    limit?: number;
  } = {}): Promise<Job[]> {
    if (!this.marketDataService?.isSplitCoordinationEnabled) return [];
    if (!Number.isInteger(limit) || limit < 1 || limit > 32) {
      throw new Error('Invalid split recovery batch limit');
    }
    const profileId = symbolProfileId ?? null;
    const claimed = await this.prismaService.$queryRaw<
      (AssetProfileIdentifier & {
        symbolProfileId: string;
        generation: string;
        date: Date;
      })[]
    >`
      WITH candidates AS (
        SELECT a."symbolProfileId"
        FROM "PortfolioSplitAdjustment" a
        JOIN "SymbolProfile" p ON p."id" = a."symbolProfileId"
        WHERE a."pending" AND p."dataSource"::text NOT IN ('MANUAL', 'RAPID_API')
          AND (${profileId}::text IS NULL OR a."symbolProfileId" = ${profileId})
          AND (a."lastAttemptAt" IS NULL OR a."lastAttemptAt" <
            (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '5 minutes')
        ORDER BY a."lastAttemptAt" NULLS FIRST, a."changedAt", a."symbolProfileId"
        LIMIT ${limit} FOR UPDATE OF a SKIP LOCKED
      ), claimed AS (
        UPDATE "PortfolioSplitAdjustment" a
        SET "lastAttemptAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM candidates c WHERE a."symbolProfileId" = c."symbolProfileId"
        RETURNING a."symbolProfileId", a."generation"
      )
      SELECT c."symbolProfileId", c."generation"::text AS generation,
        p."dataSource"::text AS "dataSource", p."symbol",
        LEAST(
          (SELECT min(m."date") FROM "MarketData" m WHERE m."dataSource" = p."dataSource"
            AND m."symbol" = p."symbol" AND m."date" < date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')),
          (SELECT min(o."date") FROM "Order" o WHERE o."symbolProfileId" = p."id"),
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '1 day'
        ) AS date
      FROM claimed c JOIN "SymbolProfile" p ON p."id" = c."symbolProfileId"
    `;

    const jobs: Job[] = [];
    for (const item of claimed) {
      try {
        jobs.push(
          ...(await this.gatherSplitAdjustment({
            ...item,
            // Include a preceding observation if the earliest stored day was
            // carried forward from an earlier trading day.
            date: getStartOfUtcDate(subDays(item.date, 7, { in: utc }))
          }))
        );
      } catch (error) {
        // Claim and pending state survive a crash or queue outage. Recovery
        // retries after the claim cooldown, without falsely completing it.
        this.logger.error(
          `Could not schedule split adjustment for ${item.symbol}`,
          error
        );
      }
    }
    return jobs;
  }

  public async gatherSymbolForDate({
    dataSource,
    date,
    symbol
  }: { date: Date } & AssetProfileIdentifier) {
    const startOfUtcDate = getStartOfUtcDate(date);

    try {
      const writeFence = this.marketDataService?.isSplitCoordinationEnabled
        ? await this.marketDataService.captureSplitWriteFence(
            marketAcquisitionIdentifiers({ dataSource, symbol })
          )
        : undefined;
      if (writeFence?.some(({ pending }) => pending)) return undefined;
      const historicalData = await this.dataProviderService.getHistoricalRaw({
        assetProfileIdentifiers: [{ dataSource, symbol }],
        from: startOfUtcDate,
        to: startOfUtcDate
      });

      const marketPrice =
        historicalData[getAssetProfileIdentifier({ dataSource, symbol })]?.[
          format(startOfUtcDate, DATE_FORMAT, { in: utc })
        ]?.marketPrice;

      if (marketPrice) {
        const state = isBefore(startOfUtcDate, getStartOfUtcDate(new Date()))
          ? 'CLOSE'
          : 'INTRADAY';

        const write = (prisma: Prisma.TransactionClient) =>
          prisma.marketData.upsert({
            create: {
              dataSource,
              marketPrice,
              symbol,
              date: startOfUtcDate,
              isCarriedForward: false
            },
            update: { marketPrice, state, isCarriedForward: false },
            where: {
              dataSource_symbol_date: {
                dataSource,
                symbol,
                date: startOfUtcDate
              }
            }
          });
        return writeFence
          ? await (marketAcquisitionIdentifiers({ dataSource, symbol }).length >
            1
              ? this.marketDataService.withSplitWriteFences({
                  identifiers: marketAcquisitionIdentifiers({
                    dataSource,
                    symbol
                  }),
                  fence: writeFence,
                  write
                })
              : this.marketDataService.withSplitWriteFence({
                  identifier: { dataSource, symbol },
                  fence: writeFence,
                  write
                }))
          : await write(this.prismaService);
      }
    } catch (error) {
      this.logger.error(error?.message);
    }

    return undefined;
  }

  public async gatherSymbols({
    dataGatheringItems,
    force = false,
    priority,
    removeOnComplete = GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_OPTIONS.removeOnComplete
  }: {
    dataGatheringItems: DataGatheringItem[];
    force?: boolean;
    priority: number;
    removeOnComplete?: JobOptions['removeOnComplete'];
  }): Promise<Job[]> {
    for (const item of dataGatheringItems) {
      this.validateHistoricalJob(
        GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME,
        item
      );
    }
    return this.addJobsToQueue(
      dataGatheringItems.map(
        ({
          dataSource,
          date,
          expectedProfileId,
          splitAdjustment,
          symbol,
          writeFence
        }) => {
          return {
            data: {
              dataSource,
              date,
              force,
              ...(this.marketDataService?.isSplitCoordinationEnabled &&
              expectedProfileId
                ? { expectedProfileId }
                : {}),
              ...(this.marketDataService?.isSplitCoordinationEnabled &&
              writeFence
                ? { writeFence }
                : {}),
              ...(splitAdjustment ? { splitAdjustment } : {}),
              symbol
            },
            name: GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME,
            opts: {
              ...GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_OPTIONS,
              priority,
              removeOnComplete,
              jobId: `${getAssetProfileIdentifier({
                dataSource,
                symbol
              })}-${date ? format(date, DATE_FORMAT, { in: utc }) : ''}${splitAdjustment ? `-split-${splitAdjustment.symbolProfileId}-${splitAdjustment.generation}` : ''}`
            }
          };
        }
      )
    );
  }

  /**
   * Returns active asset profile identifiers
   *
   * @param {StringValue} maxAge - Optional. Specifies the maximum allowed age
   * of a profile’s last update timestamp. Only asset profiles considered stale
   * are returned.
   */
  public async getActiveAssetProfileIdentifiers({
    maxAge
  }: {
    maxAge?: StringValue;
  } = {}): Promise<DataGatheringItem[]> {
    const coordinated = this.marketDataService?.isSplitCoordinationEnabled;
    const profiles = await this.prismaService.symbolProfile.findMany({
      orderBy: [{ symbol: 'asc' }, { dataSource: 'asc' }],
      select: {
        dataSource: true,
        id: true,
        symbol: true
      },
      where: {
        dataSource: {
          notIn: ['MANUAL', 'RAPID_API']
        },
        isActive: true,
        ...(maxAge && {
          updatedAt: {
            lt: subMilliseconds(new Date(), ms(maxAge))
          }
        })
      }
    });
    return profiles.map(({ dataSource, id, symbol }) => ({
      dataSource,
      symbol,
      ...(coordinated ? { expectedProfileId: id } : {})
    }));
  }

  /**
   * Removes the asset profile job of a symbol from the queue
   */
  public async removeAssetProfileJobFromQueue({
    dataSource,
    symbol
  }: AssetProfileIdentifier) {
    const identifier = { dataSource, symbol };
    if (this.marketDataService?.isSplitCoordinationEnabled) {
      const [basis] = await this.marketDataService.captureSplitWriteFence([
        identifier
      ]);
      if (!basis) return;
      const job = await this.dataGatheringQueue.getJob(
        `${this.jobIdentity(getAssetProfileIdentifier(identifier), basis)}:${dataSource}`
      );
      return job?.remove();
    }
    const job = await this.dataGatheringQueue.getJob(
      `${getAssetProfileIdentifier({ dataSource, symbol })}:${dataSource}`
    );

    return job?.remove();
  }

  private async getAssetProfileIdentifiersWithRecentMarketData(): Promise<
    AssetProfileIdentifier[]
  > {
    return (
      await this.prismaService.marketData.groupBy({
        by: ['dataSource', 'symbol'],
        where: {
          date: {
            gte: getStartOfUtcDateOfYesterday()
          },
          isCarriedForward: false,
          state: 'CLOSE'
        }
      })
    ).map(({ dataSource, symbol }) => {
      return { dataSource, symbol };
    });
  }

  private getCurrencies7D({
    assetProfileIdentifiersWithRecentMarketData
  }: {
    assetProfileIdentifiersWithRecentMarketData: AssetProfileIdentifier[];
  }): DataGatheringItem[] {
    return this.exchangeRateDataService
      .getCurrencyPairs()
      .filter(({ dataSource, symbol }) => {
        return !assetProfileIdentifiersWithRecentMarketData.some((item) => {
          return item.dataSource === dataSource && item.symbol === symbol;
        });
      })
      .map(({ dataSource, symbol }) => {
        return {
          dataSource,
          symbol,
          date: subDays(getStartOfUtcDate(new Date()), 7, { in: utc })
        };
      });
  }

  private getEarliestDate(aStartDate: Date) {
    return min([aStartDate, subYears(new Date(), 10)]);
  }

  private async getHourlyAssetProfileIdentifiers(): Promise<
    AssetProfileIdentifier[]
  > {
    const symbolProfiles = await this.prismaService.symbolProfile.findMany({
      orderBy: [{ symbol: 'asc' }, { dataSource: 'asc' }],
      select: {
        dataSource: true,
        scraperConfiguration: true,
        symbol: true
      },
      where: {
        dataGatheringFrequency: 'HOURLY',
        isActive: true
      }
    });

    return symbolProfiles
      .filter(({ dataSource, scraperConfiguration }) => {
        return isDataGatheringSupported({ dataSource, scraperConfiguration });
      })
      .map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      });
  }

  private async getSymbols7D({
    assetProfileIdentifiersWithRecentMarketData,
    withUserSubscription = false
  }: {
    assetProfileIdentifiersWithRecentMarketData: AssetProfileIdentifier[];
    withUserSubscription?: boolean;
  }): Promise<DataGatheringItem[]> {
    const symbolProfiles =
      await this.symbolProfileService.getActiveSymbolProfilesByUserSubscription(
        {
          withUserSubscription
        }
      );

    return symbolProfiles
      .filter(({ dataSource, scraperConfiguration, symbol }) => {
        return (
          !assetProfileIdentifiersWithRecentMarketData.some((item) => {
            return item.dataSource === dataSource && item.symbol === symbol;
          }) && isDataGatheringSupported({ dataSource, scraperConfiguration })
        );
      })
      .map((symbolProfile) => {
        return {
          ...symbolProfile,
          ...(this.marketDataService?.isSplitCoordinationEnabled
            ? { expectedProfileId: symbolProfile.id }
            : {}),
          date: subDays(getStartOfUtcDate(new Date()), 7, { in: utc })
        };
      });
  }

  private async getSymbolsMax(): Promise<DataGatheringItem[]> {
    const benchmarkAssetProfileIdMap: { [key: string]: boolean } = {};
    (
      (await this.propertyService.getByKey<BenchmarkProperty[]>(
        PROPERTY_BENCHMARKS
      )) ?? []
    ).forEach(({ symbolProfileId }) => {
      benchmarkAssetProfileIdMap[symbolProfileId] = true;
    });
    const startDate =
      (
        await this.prismaService.order.findFirst({
          orderBy: [{ date: 'asc' }]
        })
      )?.date ?? new Date();

    const currencyPairsToGather = this.exchangeRateDataService
      .getCurrencyPairs()
      .map(({ dataSource, symbol }) => {
        return {
          dataSource,
          symbol,
          date: this.getEarliestDate(startDate)
        };
      });

    const symbolProfilesToGather = (
      await this.prismaService.symbolProfile.findMany({
        orderBy: [{ symbol: 'asc' }],
        select: {
          _count: {
            select: { watchedBy: true }
          },
          activities: {
            orderBy: [{ date: 'asc' }],
            select: { date: true },
            take: 1
          },
          dataSource: true,
          id: true,
          scraperConfiguration: true,
          symbol: true
        },
        where: {
          isActive: true
        }
      })
    )
      .filter(({ dataSource, scraperConfiguration }) => {
        return isDataGatheringSupported({ dataSource, scraperConfiguration });
      })
      .map((symbolProfile) => {
        let date = symbolProfile.activities?.[0]?.date ?? startDate;

        if (
          benchmarkAssetProfileIdMap[symbolProfile.id] ||
          symbolProfile._count.watchedBy > 0
        ) {
          date = this.getEarliestDate(startDate);
        }

        return {
          ...symbolProfile,
          ...(this.marketDataService?.isSplitCoordinationEnabled
            ? { expectedProfileId: symbolProfile.id }
            : {}),
          date
        };
      });

    return [...currencyPairsToGather, ...symbolProfilesToGather];
  }

  private validateHistoricalJob(name: string, data: unknown): void {
    if (name !== GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME) {
      return;
    }

    const date =
      typeof data === 'object' && data !== null && 'date' in data
        ? data.date
        : undefined;

    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
      throw new Error('Invalid historical gathering date');
    }
  }
}
