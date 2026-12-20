import { publishPortfolioChangeAfterCommit } from '@ghostfolio/api/events/publish-portfolio-change-after-commit';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import {
  lockSharedProperties,
  readBenchmarkProperty
} from '@ghostfolio/api/services/property/property-coordination';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  ghostfolioPrefix,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import { UpdateAssetProfileDto } from '@ghostfolio/common/dtos';
import {
  applyAssetProfileOverrides,
  canDeleteAssetProfile,
  canMergeAssetProfile,
  getAssetProfileIdentifier,
  getCurrencyFromSymbol,
  hasGhostfolioPrefix,
  isCurrency
} from '@ghostfolio/common/helper';
import {
  AdminMarketDataDetails,
  AssetProfileIdentifier,
  AssetProfileItem,
  AssetProfilesResponse,
  DataProviderInfo,
  EnhancedAssetProfile,
  Filter
} from '@ghostfolio/common/interfaces';
import { MarketDataPreset } from '@ghostfolio/common/types';

import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AssetClass,
  AssetSubClass,
  DataSource,
  Prisma,
  SymbolProfile
} from '@prisma/client';
import { StatusCodes, getReasonPhrase } from 'http-status-codes';
import { groupBy } from 'lodash-es';
import { randomUUID } from 'node:crypto';

@Injectable()
export class AssetProfilesService {
  private readonly logger = new Logger(AssetProfilesService.name);

  public constructor(
    private readonly activitiesService: ActivitiesService,
    private readonly assetProfileSplitService: AssetProfileSplitService,
    private readonly benchmarkService: BenchmarkService,
    private readonly dataGatheringService: DataGatheringService,
    private readonly dataProviderService: DataProviderService,
    private readonly eventEmitter: EventEmitter2,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly propertyService: PropertyService,
    private readonly symbolProfileService: SymbolProfileService
  ) {}

  public async addAssetProfile({
    currency,
    dataSource,
    symbol
  }: AssetProfileIdentifier & { currency: string }): Promise<
    SymbolProfile | never
  > {
    try {
      if (dataSource === 'MANUAL') {
        if (!hasGhostfolioPrefix(symbol)) {
          throw new BadRequestException(
            `symbol ("${symbol}") must start with the prefix "${ghostfolioPrefix}_" for the data source ("${dataSource}")`
          );
        }

        return await this.symbolProfileService.add({
          currency,
          dataSource,
          symbol
        });
      }

      const assetProfiles = await this.dataProviderService.getAssetProfiles([
        { dataSource, symbol }
      ]);

      const assetProfile =
        assetProfiles[getAssetProfileIdentifier({ dataSource, symbol })];

      if (!assetProfile?.currency) {
        throw new BadRequestException(
          `Asset profile not found for ${symbol} (${dataSource})`
        );
      }

      return await this.symbolProfileService.add(
        assetProfile as Prisma.SymbolProfileCreateInput
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Asset profile of ${symbol} (${dataSource}) already exists`
        );
      }

      throw error;
    }
  }

  public async createSplit({
    dataSource,
    date,
    denominator,
    numerator,
    symbol,
    symbolProfileId
  }: {
    date: Date;
    denominator: number;
    numerator: number;
    symbolProfileId: string;
  } & AssetProfileIdentifier) {
    this.assertSplitAdjustmentSupported(dataSource);
    const split = { date, denominator, numerator, symbolProfileId };
    const assetProfileSplit = this.marketDataService.isSplitCoordinationEnabled
      ? await this.marketDataService.withSplitProfileMutation({
          identifier: { dataSource, symbol },
          symbolProfileId,
          write: (transaction) =>
            this.assetProfileSplitService.upsert({ ...split, transaction })
        })
      : await this.assetProfileSplitService.upsert(split);

    if (this.marketDataService.isSplitCoordinationEnabled) {
      await this.scheduleSplitAdjustmentAfterCommit(symbolProfileId);
    } else {
      await this.gatherSymbolAndEmitPortfolioChangedEvents({
        dataSource,
        symbol,
        symbolProfileId
      });
    }

    return assetProfileSplit;
  }

  public async deleteProfileData({
    dataSource,
    symbol
  }: AssetProfileIdentifier) {
    if (this.marketDataService.isSplitCoordinationEnabled) {
      return this.deleteCoordinatedProfileData({ dataSource, symbol });
    }

    const [assetProfile] = await this.symbolProfileService.getSymbolProfiles([
      { dataSource, symbol }
    ]);

    if (assetProfile) {
      const benchmarkAssetProfiles =
        await this.benchmarkService.getBenchmarkAssetProfiles();

      const isBenchmark = benchmarkAssetProfiles.some(({ id }) => {
        return id === assetProfile.id;
      });

      if (
        !canDeleteAssetProfile({
          isBenchmark,
          activitiesCount: assetProfile.activitiesCount,
          symbol: assetProfile.symbol,
          watchedByCount: assetProfile.watchedByCount ?? 0
        })
      ) {
        throw new HttpException(
          getReasonPhrase(StatusCodes.FORBIDDEN),
          StatusCodes.FORBIDDEN
        );
      }
    }

    const currency = getCurrencyFromSymbol(symbol);

    const customCurrencies = await this.propertyService.getByKey<string[]>(
      PROPERTY_CURRENCIES,
      { skipCache: true }
    );

    if (customCurrencies.includes(currency)) {
      await this.marketDataService.deleteMany({ dataSource, symbol });

      const updatedCustomCurrencies = customCurrencies.filter(
        (customCurrency) => {
          return customCurrency !== currency;
        }
      );

      await this.propertyService.put({
        key: PROPERTY_CURRENCIES,
        value: JSON.stringify(updatedCustomCurrencies)
      });

      await this.exchangeRateDataService.initialize();
    } else {
      // A currency pair has market data, but no asset profile, hence the
      // asset profile is deleted with deleteMany(), which does not throw if
      // no record exists
      await this.prismaService.$transaction([
        this.prismaService.marketData.deleteMany({
          where: { dataSource, symbol }
        }),
        this.prismaService.symbolProfile.deleteMany({
          where: { dataSource, symbol }
        })
      ]);
    }
  }

  public async deleteSplit({
    dataSource,
    id,
    symbol,
    symbolProfileId
  }: {
    id: string;
    symbolProfileId: string;
  } & AssetProfileIdentifier) {
    this.assertSplitAdjustmentSupported(dataSource);
    const split = { id, symbolProfileId };
    const isDeleted = this.marketDataService.isSplitCoordinationEnabled
      ? await this.marketDataService.withSplitProfileMutation({
          identifier: { dataSource, symbol },
          symbolProfileId,
          write: (transaction) =>
            this.assetProfileSplitService.deleteById({ ...split, transaction })
        })
      : await this.assetProfileSplitService.deleteById(split);

    if (!isDeleted) {
      throw new NotFoundException();
    }

    if (this.marketDataService.isSplitCoordinationEnabled) {
      await this.scheduleSplitAdjustmentAfterCommit(symbolProfileId);
    } else {
      await this.gatherSymbolAndEmitPortfolioChangedEvents({
        dataSource,
        symbol,
        symbolProfileId
      });
    }
  }

  private assertSplitAdjustmentSupported(dataSource: DataSource): void {
    if (
      this.marketDataService.isSplitCoordinationEnabled &&
      (dataSource === 'MANUAL' || dataSource === 'RAPID_API')
    ) {
      throw new BadRequestException(
        'Split adjustment requires a supported historical data provider'
      );
    }
  }

  private async scheduleSplitAdjustmentAfterCommit(
    symbolProfileId: string
  ): Promise<void> {
    try {
      const jobs =
        await this.dataGatheringService.schedulePendingSplitAdjustments({
          symbolProfileId
        });
      if (jobs.length) {
        void Promise.all(jobs.map((job) => job.finished()))
          .then(() => this.emitPortfolioChangedEvents(symbolProfileId))
          .catch((error) =>
            this.logger.error('Split adjustment did not complete', error)
          );
      }
    } catch (error) {
      // The split is already committed. Do not misreport a failed enqueue as
      // a failed mutation; persistent recovery will reschedule it.
      this.logger.error('Could not schedule committed split adjustment', error);
    }
  }

  /**
   * Gathers the market data of the given asset profile and invalidates the
   * portfolio snapshots of the affected users as soon as it is available.
   * Emitting the events earlier would recompute the snapshots from
   * split-adjusted quantities and not yet split-adjusted market prices.
   *
   * With withImmediateInvalidation the snapshots are invalidated a second
   * time, before the gathering. This is necessary if the snapshots are already
   * wrong without new market data, because the invalidation after the
   * gathering is held in memory and is therefore lost if the process restarts.
   */
  public async gatherSymbolAndEmitPortfolioChangedEvents({
    dataSource,
    force = true,
    symbol,
    symbolProfileId,
    withImmediateInvalidation = false
  }: {
    force?: boolean;
    symbolProfileId: string;
    withImmediateInvalidation?: boolean;
  } & AssetProfileIdentifier) {
    if (withImmediateInvalidation) {
      await this.emitPortfolioChangedEvents(symbolProfileId);
    }

    const jobs = await this.dataGatheringService.gatherSymbol({
      dataSource,
      force,
      symbol
    });

    void Promise.allSettled(
      jobs.map((job) => {
        return job.finished();
      })
    )
      .then(() => {
        return this.emitPortfolioChangedEvents(symbolProfileId);
      })
      .catch((error) => {
        this.logger.error(
          `Could not emit the portfolio changed events of the asset profile ${getAssetProfileIdentifier({ dataSource, symbol })}`,
          error.stack
        );
      });
  }

  public async getAssetProfile({
    dataSource,
    symbol
  }: AssetProfileIdentifier): Promise<AdminMarketDataDetails> {
    let activitiesCount: EnhancedAssetProfile['activitiesCount'] = 0;
    let currency: EnhancedAssetProfile['currency'] = '-';
    let dateOfFirstActivity: EnhancedAssetProfile['dateOfFirstActivity'];

    const isCurrencyAssetProfile = isCurrency(getCurrencyFromSymbol(symbol));

    if (isCurrencyAssetProfile) {
      currency = getCurrencyFromSymbol(symbol);
      ({ activitiesCount, dateOfFirstActivity } =
        await this.activitiesService.getStatisticsByCurrency(currency));
    }

    const [[assetProfile], marketData, splits] = await Promise.all([
      this.symbolProfileService.getSymbolProfiles([
        {
          dataSource,
          symbol
        }
      ]),
      this.marketDataService.marketDataItems({
        orderBy: {
          date: 'asc'
        },
        where: {
          dataSource,
          symbol
        }
      }),
      this.assetProfileSplitService.getSplits({ dataSource, symbol })
    ]);

    if (assetProfile) {
      assetProfile.dataProviderInfo = this.dataProviderService
        .getDataProvider(assetProfile.dataSource)
        .getDataProviderInfo();
    }

    return {
      marketData,
      splits,
      assetProfile: assetProfile ?? {
        activitiesCount,
        currency,
        dataSource,
        dateOfFirstActivity,
        symbol,
        assetClass: isCurrencyAssetProfile ? AssetClass.LIQUIDITY : undefined,
        assetSubClass: isCurrencyAssetProfile ? AssetSubClass.CASH : undefined,
        isActive: true
      }
    };
  }

  public async getAssetProfiles({
    filters = [],
    presetId,
    sortColumn,
    sortDirection = 'asc',
    skip,
    take = Number.MAX_SAFE_INTEGER
  }: {
    filters?: Filter[];
    presetId?: MarketDataPreset;
    skip?: number;
    sortColumn?: string;
    sortDirection?: Prisma.SortOrder;
    take?: number;
  }): Promise<AssetProfilesResponse> {
    let orderBy: Prisma.Enumerable<Prisma.SymbolProfileOrderByWithRelationInput> =
      [{ symbol: 'asc' }];
    const where: Prisma.SymbolProfileWhereInput = {};

    if (presetId === 'BENCHMARKS') {
      const benchmarkAssetProfiles =
        await this.benchmarkService.getBenchmarkAssetProfiles();

      where.id = {
        in: benchmarkAssetProfiles.map(({ id }) => {
          return id;
        })
      };
    } else if (presetId === 'CURRENCIES') {
      return this.getAssetProfilesForCurrencies();
    } else if (
      presetId === 'ETF_WITHOUT_COUNTRIES' ||
      presetId === 'ETF_WITHOUT_SECTORS'
    ) {
      filters = [{ id: 'ETF', type: 'ASSET_SUB_CLASS' }];
    } else if (presetId === 'NO_ACTIVITIES') {
      where.activities = {
        none: {}
      };
    }

    const {
      ASSET_SUB_CLASS: [filterByAssetSubClass] = [],
      DATA_SOURCE: [filterByDataSource] = [],
      SEARCH_QUERY: [filterBySearchQuery] = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    if (filterByAssetSubClass) {
      where.assetSubClass = AssetSubClass[filterByAssetSubClass.id];
    }

    if (filterByDataSource) {
      where.dataSource = DataSource[filterByDataSource.id];
    }

    if (filterBySearchQuery) {
      where.OR = [
        { id: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { isin: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { name: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { symbol: { mode: 'insensitive', startsWith: filterBySearchQuery.id } }
      ];
    }

    if (sortColumn) {
      orderBy = [{ [sortColumn]: sortDirection }];

      if (sortColumn === 'activitiesCount') {
        orderBy = [
          {
            activities: {
              _count: sortDirection
            }
          }
        ];
      }
    }

    const symbolProfileResult = await Promise.all([
      this.prismaService.symbolProfile.findMany({
        skip,
        take,
        where,
        orderBy: [...orderBy, { id: sortDirection }],
        select: {
          _count: {
            select: {
              activities: true,
              watchedBy: true
            }
          },
          activities: {
            orderBy: [{ date: 'asc' }],
            select: { date: true },
            take: 1
          },
          assetClass: true,
          assetProfileOverrides: true,
          assetSubClass: true,
          comment: true,
          countries: true,
          currency: true,
          dataSource: true,
          id: true,
          isin: true,
          isActive: true,
          name: true,
          scraperConfiguration: true,
          sectors: true,
          symbol: true
        }
      }),
      this.prismaService.symbolProfile.count({ where })
    ]);
    const symbolProfiles = symbolProfileResult[0];
    let count = symbolProfileResult[1];

    const symbolProfileIdsUsedByUsersWithSubscription =
      await this.getSymbolProfileIdsUsedByUsersWithSubscription(
        symbolProfiles
          .filter(({ _count }) => {
            return _count.activities > 0;
          })
          .map(({ id }) => {
            return id;
          })
      );

    const dataProviderInfoMap = new Map<DataSource, DataProviderInfo>(
      [
        ...new Set(
          symbolProfiles.map(({ dataSource }) => {
            return dataSource;
          })
        )
      ].map((dataSource) => {
        return [
          dataSource,
          this.dataProviderService
            .getDataProvider(dataSource)
            .getDataProviderInfo()
        ];
      })
    );

    let assetProfiles: AssetProfileItem[] = await Promise.all(
      symbolProfiles.map(async (assetProfile) => {
        const {
          _count,
          activities,
          comment,
          currency,
          dataSource,
          id,
          isin,
          isActive,
          symbol
        } = assetProfile;

        const { assetClass, assetSubClass, countries, name, sectors } =
          applyAssetProfileOverrides(
            assetProfile,
            assetProfile.assetProfileOverrides
          );

        const countriesCount = countries ? Object.keys(countries).length : 0;

        const lastMarketPrice = (
          await this.marketDataService.getLatest({ dataSource, symbol })
        )?.marketPrice;

        const marketDataItemCount = await this.prismaService.marketData.count({
          where: {
            dataSource,
            symbol
          }
        });

        const sectorsCount = sectors ? Object.keys(sectors).length : 0;

        return {
          assetClass,
          assetSubClass,
          comment,
          countriesCount,
          currency,
          dataSource,
          id,
          isActive,
          isin,
          lastMarketPrice,
          marketDataItemCount,
          name,
          sectorsCount,
          symbol,
          activitiesCount: _count.activities,
          dataProviderInfo: dataProviderInfoMap.get(dataSource),
          date: activities?.[0]?.date,
          isUsedByUsersWithSubscription:
            symbolProfileIdsUsedByUsersWithSubscription.has(id),
          watchedByCount: _count.watchedBy
        };
      })
    );

    if (presetId) {
      if (presetId === 'ETF_WITHOUT_COUNTRIES') {
        assetProfiles = assetProfiles.filter(({ countriesCount }) => {
          return countriesCount === 0;
        });
      } else if (presetId === 'ETF_WITHOUT_SECTORS') {
        assetProfiles = assetProfiles.filter(({ sectorsCount }) => {
          return sectorsCount === 0;
        });
      }

      count = assetProfiles.length;
    }

    return {
      assetProfiles,
      count
    };
  }

  /**
   * Merges the source asset profile into the target asset profile. The
   * activities, the watchlist entries and the market data which is missing
   * there are moved to the target asset profile. The metadata of the source
   * asset profile is discarded, because the target asset profile is the
   * authoritative one. Then the source asset profile is deleted and the market
   * data of the target asset profile is gathered again.
   */
  public async mergeAssetProfile(
    sourceAssetProfileIdentifier: AssetProfileIdentifier,
    targetAssetProfileIdentifier: AssetProfileIdentifier
  ): Promise<EnhancedAssetProfile> {
    if (
      getAssetProfileIdentifier(sourceAssetProfileIdentifier) ===
      getAssetProfileIdentifier(targetAssetProfileIdentifier)
    ) {
      throw new BadRequestException(
        'The source and the target asset profile must be different'
      );
    }

    // The rules of the symbol apply to both asset profiles and are examined
    // first. The remaining rules apply to the source asset profile only,
    // because the merge deletes it
    for (const assetProfileIdentifier of [
      sourceAssetProfileIdentifier,
      targetAssetProfileIdentifier
    ]) {
      if (!canMergeAssetProfile(assetProfileIdentifier)) {
        throw new BadRequestException(
          `The asset profile ${getAssetProfileIdentifier(assetProfileIdentifier)} cannot be merged`
        );
      }
    }

    const [sourceAssetProfile, targetAssetProfile] = await Promise.all([
      this.prismaService.symbolProfile.findUnique({
        include: { watchedBy: { select: { id: true } } },
        where: {
          dataSource_symbol: {
            dataSource: sourceAssetProfileIdentifier.dataSource,
            symbol: sourceAssetProfileIdentifier.symbol
          }
        }
      }),
      this.prismaService.symbolProfile.findUnique({
        where: {
          dataSource_symbol: {
            dataSource: targetAssetProfileIdentifier.dataSource,
            symbol: targetAssetProfileIdentifier.symbol
          }
        }
      })
    ]);

    if (!sourceAssetProfile || !targetAssetProfile) {
      throw new NotFoundException(
        'The source or the target asset profile does not exist'
      );
    }

    // An activity without a currency inherits the currency of its asset
    // profile, hence a merge into an asset profile with another currency
    // would change the value of the moved activities
    if (sourceAssetProfile.currency !== targetAssetProfile.currency) {
      throw new BadRequestException(
        `The currency of the source asset profile (${sourceAssetProfile.currency}) does not match the currency of the target asset profile (${targetAssetProfile.currency})`
      );
    }

    // A user asset profile must not become accessible to another user and a
    // user must not become unable to be deleted, because the activities of the
    // source asset profile would keep a reference to it
    if (sourceAssetProfile.userId !== targetAssetProfile.userId) {
      throw new BadRequestException(
        'The source and the target asset profile must belong to the same user'
      );
    }

    const [isBenchmark, splitsCount] = await Promise.all([
      this.benchmarkService.isBenchmark(sourceAssetProfile.id),
      this.prismaService.assetProfileSplit.count({
        where: {
          symbolProfileId: {
            in: [sourceAssetProfile.id, targetAssetProfile.id]
          }
        }
      })
    ]);

    if (
      !canMergeAssetProfile({
        isBenchmark,
        splitsCount,
        symbol: sourceAssetProfileIdentifier.symbol
      })
    ) {
      throw new BadRequestException(
        `The asset profile ${getAssetProfileIdentifier(sourceAssetProfileIdentifier)} cannot be merged. Remove the benchmark and the splits before the merge.`
      );
    }

    const buildMergeOperations = async (
      prisma: Prisma.TransactionClient,
      source: NonNullable<typeof sourceAssetProfile>
    ) => {
      const marketDataItems = await prisma.marketData.findMany({
        select: {
          date: true,
          isCarriedForward: true,
          marketPrice: true,
          state: true
        },
        where: {
          dataSource: sourceAssetProfileIdentifier.dataSource,
          symbol: sourceAssetProfileIdentifier.symbol
        }
      });

      const operations: Prisma.PrismaPromise<unknown>[] = [
        prisma.order.updateMany({
          data: { symbolProfileId: targetAssetProfile.id },
          where: { symbolProfileId: sourceAssetProfile.id }
        }),
        prisma.symbolProfile.update({
          data: {
            watchedBy: {
              connect: source.watchedBy.map(({ id }) => {
                return { id };
              })
            }
          },
          where: { id: targetAssetProfile.id }
        }),
        prisma.marketData.createMany({
          data: marketDataItems.map(
            ({ date, isCarriedForward, marketPrice, state }) => {
              return {
                date,
                isCarriedForward,
                marketPrice,
                state,
                dataSource: targetAssetProfileIdentifier.dataSource,
                symbol: targetAssetProfileIdentifier.symbol
              };
            }
          ),
          skipDuplicates: true
        }),
        // The market data has no relation to the asset profile and is therefore
        // not deleted in cascade
        prisma.marketData.deleteMany({
          where: {
            dataSource: sourceAssetProfileIdentifier.dataSource,
            symbol: sourceAssetProfileIdentifier.symbol
          }
        }),
        prisma.symbolProfile.delete({
          where: { id: sourceAssetProfile.id }
        })
      ];
      return operations;
    };

    const mergeDescription = `${getAssetProfileIdentifier(
      sourceAssetProfileIdentifier
    )} into ${getAssetProfileIdentifier(targetAssetProfileIdentifier)}`;

    try {
      if (this.marketDataService.isSplitCoordinationEnabled) {
        const identifiers = [
          sourceAssetProfileIdentifier,
          targetAssetProfileIdentifier
        ];
        const fence =
          await this.marketDataService.captureSplitWriteFence(identifiers);
        const expected = new Map([
          [
            getAssetProfileIdentifier(sourceAssetProfileIdentifier),
            sourceAssetProfile.id
          ],
          [
            getAssetProfileIdentifier(targetAssetProfileIdentifier),
            targetAssetProfile.id
          ]
        ]);
        if (
          fence.length !== 2 ||
          fence.some(
            (basis) =>
              basis.profileId !== expected.get(getAssetProfileIdentifier(basis))
          )
        ) {
          throw new ConflictException(
            'The asset profiles changed; reload them before merging'
          );
        }
        await this.marketDataService.withSplitWriteFences({
          identifiers,
          fence,
          write: async (prisma) => {
            await lockSharedProperties(prisma);
            if (
              (await readBenchmarkProperty(prisma)).some(
                ({ symbolProfileId }) =>
                  symbolProfileId === sourceAssetProfile.id
              )
            ) {
              throw new ConflictException(
                'The source asset profile is a benchmark; remove the benchmark before merging'
              );
            }
            // Re-read the profiles and split counts after locking both market
            // identities. In particular, never copy a history read before a
            // concurrent split was created or deleted.
            const source = await prisma.symbolProfile.findUniqueOrThrow({
              include: { watchedBy: { select: { id: true } } },
              where: { id: sourceAssetProfile.id }
            });
            const target = await prisma.symbolProfile.findUniqueOrThrow({
              where: { id: targetAssetProfile.id }
            });
            if (
              getAssetProfileIdentifier(source) !==
                getAssetProfileIdentifier(sourceAssetProfileIdentifier) ||
              getAssetProfileIdentifier(target) !==
                getAssetProfileIdentifier(targetAssetProfileIdentifier) ||
              source.currency !== target.currency ||
              source.userId !== target.userId ||
              (await prisma.assetProfileSplit.count({
                where: { symbolProfileId: { in: [source.id, target.id] } }
              })) !== 0
            ) {
              throw new ConflictException(
                'The asset profiles or splits changed; reload them before merging'
              );
            }
            for (const operation of await buildMergeOperations(
              prisma,
              source
            )) {
              await operation;
            }
            // Both the retired identity and the authoritative merged history
            // must reject acquisitions which predate this transaction.
            await this.marketDataService.rotateMarketSeriesBasis(
              prisma,
              identifiers
            );
          }
        });
      } else {
        const operations = await buildMergeOperations(
          this.prismaService,
          sourceAssetProfile
        );
        await this.prismaService.$transaction(operations);
      }
    } catch (error) {
      this.logger.error(
        `Could not merge the asset profile ${mergeDescription}`,
        error.stack
      );

      if (error instanceof ConflictException) {
        throw error;
      }

      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new ConflictException(
          `The asset profile ${mergeDescription} could not be merged, because it has been changed in the meantime`
        );
      }

      throw new InternalServerErrorException(
        `The asset profile ${mergeDescription} could not be merged`
      );
    }

    // The merge is committed at this point. The gathering of the market data
    // only updates derived data, thus an error must not fail the request.
    // Otherwise the admin would retry a merge which has already been done.
    try {
      // The activities now refer to the market data of the target asset
      // profile, hence the portfolio snapshots are already wrong and are
      // invalidated immediately. The market data is not gathered with force,
      // because a forced gathering deletes the market data of the days which
      // the data provider does not return, including the days which have been
      // copied from the source asset profile.
      await this.gatherSymbolAndEmitPortfolioChangedEvents({
        ...targetAssetProfileIdentifier,
        force: false,
        symbolProfileId: targetAssetProfile.id,
        withImmediateInvalidation: true
      });
    } catch (error) {
      this.logger.error(
        `The asset profile ${mergeDescription} has been merged, but the market data could not be gathered`,
        error.stack
      );
    }

    const [mergedAssetProfile] =
      await this.symbolProfileService.getSymbolProfiles([
        targetAssetProfileIdentifier
      ]);

    if (!mergedAssetProfile) {
      this.logger.error(
        `The asset profile ${mergeDescription} has been merged, but the merged asset profile could not be read`
      );

      throw new InternalServerErrorException(
        `The asset profile ${mergeDescription} has been merged, but the merged asset profile could not be read. Reload the page.`
      );
    }

    return mergedAssetProfile;
  }

  public async patchAssetProfileData(
    { dataSource, symbol }: AssetProfileIdentifier,
    {
      assetClass,
      assetSubClass,
      comment,
      countries,
      currency,
      dataGatheringFrequency,
      dataSource: newDataSource,
      holdings,
      isActive,
      name,
      scraperConfiguration,
      sectors,
      symbol: newSymbol,
      symbolMapping,
      url
    }: Prisma.SymbolProfileUpdateInput
  ) {
    const isConversionToManualDataSource =
      newDataSource === DataSource.MANUAL && dataSource !== DataSource.MANUAL;

    if (isConversionToManualDataSource && !newSymbol) {
      newSymbol = randomUUID();
    }

    if (
      newDataSource &&
      newSymbol &&
      (newDataSource !== dataSource || newSymbol !== symbol)
    ) {
      const newAssetProfileIdentifier: AssetProfileIdentifier = {
        dataSource: newDataSource as DataSource,
        symbol: newSymbol as string
      };

      if (this.marketDataService.isSplitCoordinationEnabled) {
        return this.changeCoordinatedAssetProfileIdentifier({
          source: { dataSource, symbol },
          target: newAssetProfileIdentifier,
          isConversionToManualDataSource
        });
      }

      const [assetProfile] = await this.symbolProfileService.getSymbolProfiles([
        newAssetProfileIdentifier
      ]);

      if (assetProfile) {
        throw new ConflictException(
          `An asset profile for ${newAssetProfileIdentifier.symbol} (${newAssetProfileIdentifier.dataSource}) exists already`
        );
      }

      const operations: Prisma.PrismaPromise<unknown>[] = [
        this.symbolProfileService.updateAssetProfileIdentifier(
          {
            dataSource,
            symbol
          },
          newAssetProfileIdentifier
        ),
        this.marketDataService.updateAssetProfileIdentifier(
          {
            dataSource,
            symbol
          },
          newAssetProfileIdentifier
        )
      ];

      if (isConversionToManualDataSource) {
        const currentAssetProfile =
          await this.prismaService.symbolProfile.findUnique({
            include: { assetProfileOverrides: true },
            where: { dataSource_symbol: { dataSource, symbol } }
          });

        if (!currentAssetProfile) {
          throw new HttpException(
            getReasonPhrase(StatusCodes.NOT_FOUND),
            StatusCodes.NOT_FOUND
          );
        }

        const currentAssetProfileWithOverrides = applyAssetProfileOverrides(
          currentAssetProfile,
          currentAssetProfile.assetProfileOverrides
        );

        operations.push(
          // The overrides are applied on every read, so delete them and
          // persist the merged values in the asset profile instead
          this.symbolProfileService.deleteAssetProfileOverrides(
            newAssetProfileIdentifier
          ),
          this.symbolProfileService.updateSymbolProfile(
            newAssetProfileIdentifier,
            {
              assetClass: currentAssetProfileWithOverrides.assetClass,
              assetSubClass: currentAssetProfileWithOverrides.assetSubClass,
              countries:
                currentAssetProfileWithOverrides.countries ?? undefined,
              holdings: currentAssetProfileWithOverrides.holdings ?? undefined,
              name: currentAssetProfileWithOverrides.name,
              sectors: currentAssetProfileWithOverrides.sectors ?? undefined,
              url: currentAssetProfileWithOverrides.url
            }
          )
        );
      }

      try {
        await this.prismaService.$transaction(operations);
      } catch {
        throw new HttpException(
          getReasonPhrase(StatusCodes.BAD_REQUEST),
          StatusCodes.BAD_REQUEST
        );
      }

      const [updatedAssetProfile] =
        await this.symbolProfileService.getSymbolProfiles([
          newAssetProfileIdentifier
        ]);

      return updatedAssetProfile;
    } else {
      const assetProfileOverrides = {
        assetClass: assetClass as AssetClass,
        assetSubClass: assetSubClass as AssetSubClass,
        countries: countries as Prisma.JsonArray,
        holdings: holdings as Prisma.JsonArray,
        name: name as string,
        sectors: sectors as Prisma.JsonArray,
        url: url as string
      };

      const updatedSymbolProfile: Prisma.SymbolProfileUpdateInput = {
        comment,
        currency,
        dataGatheringFrequency,
        dataSource,
        isActive,
        scraperConfiguration,
        symbol,
        symbolMapping,
        ...this.symbolProfileService.getAssetProfileUpdateInput(
          { dataSource, symbol },
          assetProfileOverrides
        )
      };

      if (this.marketDataService.isSplitCoordinationEnabled) {
        const identifier = { dataSource, symbol };
        const fence = await this.marketDataService.captureSplitWriteFence([
          identifier
        ]);
        const profileId = fence[0]?.profileId;
        if (!profileId) {
          throw new NotFoundException('The asset profile does not exist');
        }

        return this.marketDataService.withSplitWriteFence({
          identifier,
          fence,
          write: async (prisma) => {
            await this.marketDataService.lockCoordinatedProfile(
              prisma,
              profileId,
              identifier
            );
            // This branch edits metadata only; identity changes have their
            // own coordinated path above.
            const data = { ...updatedSymbolProfile };
            delete data.dataSource;
            delete data.symbol;
            await prisma.symbolProfile.update({
              where: { id: profileId },
              data
            });
            const [updated] = await this.symbolProfileService.getSymbolProfiles(
              [identifier],
              prisma
            );
            if (updated?.id !== profileId) {
              throw new ConflictException(
                'The updated asset profile could not be verified'
              );
            }
            return updated;
          }
        });
      }

      await this.symbolProfileService.updateSymbolProfile(
        {
          dataSource,
          symbol
        },
        updatedSymbolProfile
      );

      const [updatedAssetProfile] =
        await this.symbolProfileService.getSymbolProfiles([
          {
            dataSource: dataSource as DataSource,
            symbol: symbol as string
          }
        ]);

      return updatedAssetProfile;
    }
  }

  private async changeCoordinatedAssetProfileIdentifier({
    source,
    target,
    isConversionToManualDataSource
  }: {
    source: AssetProfileIdentifier;
    target: AssetProfileIdentifier;
    isConversionToManualDataSource: boolean;
  }): Promise<EnhancedAssetProfile> {
    const identifiers = [source, target];
    const fence =
      await this.marketDataService.captureSplitWriteFence(identifiers);
    const sourceBasis = fence.find(
      (basis) =>
        getAssetProfileIdentifier(basis) === getAssetProfileIdentifier(source)
    );
    const targetBasis = fence.find(
      (basis) =>
        getAssetProfileIdentifier(basis) === getAssetProfileIdentifier(target)
    );
    const profileId = sourceBasis?.profileId;
    if (!profileId) {
      throw new NotFoundException('The asset profile does not exist');
    }
    if (targetBasis?.profileId !== null) {
      throw new ConflictException(
        'The destination asset profile already exists'
      );
    }

    return this.marketDataService.withSplitWriteFences({
      identifiers,
      fence,
      write: async (prisma) => {
        await this.marketDataService.lockCoordinatedProfile(
          prisma,
          profileId,
          source
        );
        const profile = await prisma.symbolProfile.findUniqueOrThrow({
          where: { id: profileId },
          include: { assetProfileOverrides: true }
        });
        // Moving a split-bearing instrument between provider identities needs
        // an explicit historical migration. Never implicitly certify it, and
        // never strand a pending generation on an unsupported provider.
        if (
          await prisma.assetProfileSplit.count({
            where: { symbolProfileId: profileId }
          })
        ) {
          throw new ConflictException(
            'An asset profile with recorded splits requires an explicit identity migration'
          );
        }
        // MarketData has no FK to SymbolProfile. An orphan destination series
        // is not safe to merge into the renamed instrument, even without a
        // date collision. The destination must be empty.
        if (
          await prisma.marketData.findFirst({
            where: target,
            select: { id: true }
          })
        ) {
          throw new ConflictException(
            'The destination already contains market data'
          );
        }
        const data: Prisma.SymbolProfileUpdateInput = { ...target };
        if (isConversionToManualDataSource) {
          const merged = applyAssetProfileOverrides(
            profile,
            profile.assetProfileOverrides
          );
          Object.assign(data, {
            assetClass: merged.assetClass,
            assetSubClass: merged.assetSubClass,
            countries: merged.countries ?? undefined,
            holdings: merged.holdings ?? undefined,
            name: merged.name,
            sectors: merged.sectors ?? undefined,
            url: merged.url
          });
          await prisma.assetProfileOverrides.deleteMany({
            where: { symbolProfileId: profileId }
          });
        }
        await prisma.symbolProfile.update({ where: { id: profileId }, data });
        await prisma.marketData.updateMany({ where: source, data: target });
        await this.marketDataService.rotateReadyMarketBasis(prisma, profileId);
        await this.marketDataService.rotateMarketSeriesBasis(
          prisma,
          identifiers
        );
        const [updated] = await this.symbolProfileService.getSymbolProfiles(
          [target],
          prisma
        );
        if (updated?.id !== profileId) {
          throw new ConflictException(
            'The renamed asset profile could not be verified'
          );
        }
        return updated;
      }
    });
  }

  private async deleteCoordinatedProfileData(
    identifier: AssetProfileIdentifier
  ): Promise<void> {
    const removedCustomCurrency =
      await this.marketDataService.deleteCoordinatedProfileData({
        identifier,
        allowCustomCurrencyRemoval: true
      });
    if (removedCustomCurrency) {
      // The durable deletion has committed. A failing derived-data refresh
      // must not turn it into an apparent failure that invites a retry.
      this.propertyService.invalidateCache();
      try {
        await this.exchangeRateDataService.initialize();
      } catch (error) {
        this.logger.error(
          'Custom currency deleted but FX refresh failed',
          error
        );
      }
    }
  }

  public async updateAssetProfile(
    { dataSource, symbol }: AssetProfileIdentifier,
    assetProfileData: UpdateAssetProfileDto
  ): Promise<EnhancedAssetProfile> {
    const notFoundMessage = `Could not find the asset profile for ${symbol} (${dataSource})`;

    this.validateAssetProfileIdentifierUpdate(assetProfileData);

    const hasChanges = Object.values(assetProfileData).some((value) => {
      return value !== undefined;
    });

    if (hasChanges) {
      try {
        const updatedAssetProfile = await this.patchAssetProfileData(
          { dataSource, symbol },
          assetProfileData
        );

        if (!updatedAssetProfile) {
          throw new NotFoundException(notFoundMessage);
        }

        return updatedAssetProfile;
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2025'
        ) {
          throw new NotFoundException(notFoundMessage);
        }

        throw error;
      }
    }

    const [assetProfile] = await this.symbolProfileService.getSymbolProfiles([
      {
        dataSource,
        symbol
      }
    ]);

    if (!assetProfile) {
      throw new NotFoundException(notFoundMessage);
    }

    return assetProfile;
  }

  private async emitPortfolioChangedEvents(symbolProfileId: string) {
    const userIds =
      await this.activitiesService.getUserIdsBySymbolProfileId(symbolProfileId);

    for (const userId of userIds) {
      await publishPortfolioChangeAfterCommit(this.eventEmitter, userId);
    }
  }

  private async getAssetProfilesForCurrencies(): Promise<AssetProfilesResponse> {
    const currencyPairs = this.exchangeRateDataService.getCurrencyPairs();

    const assetProfilePromises: Promise<AssetProfileItem>[] = currencyPairs.map(
      async ({ dataSource, symbol }) => {
        let activitiesCount: EnhancedAssetProfile['activitiesCount'] = 0;
        let currency: EnhancedAssetProfile['currency'] = '-';
        let dateOfFirstActivity: EnhancedAssetProfile['dateOfFirstActivity'];

        if (isCurrency(getCurrencyFromSymbol(symbol))) {
          currency = getCurrencyFromSymbol(symbol);
          ({ activitiesCount, dateOfFirstActivity } =
            await this.activitiesService.getStatisticsByCurrency(currency));
        }

        const lastMarketPrice = (
          await this.marketDataService.getLatest({ dataSource, symbol })
        )?.marketPrice;

        const marketDataItemCount = await this.prismaService.marketData.count({
          where: {
            dataSource,
            symbol
          }
        });

        return {
          activitiesCount,
          currency,
          dataSource,
          lastMarketPrice,
          marketDataItemCount,
          symbol,
          assetClass: AssetClass.LIQUIDITY,
          assetSubClass: AssetSubClass.CASH,
          countriesCount: 0,
          date: dateOfFirstActivity,
          id: undefined,
          isActive: true,
          name: symbol,
          sectorsCount: 0,
          watchedByCount: 0
        };
      }
    );

    const assetProfiles = await Promise.all(assetProfilePromises);
    return { assetProfiles, count: assetProfiles.length };
  }

  private async getSymbolProfileIdsUsedByUsersWithSubscription(
    symbolProfileIds: string[]
  ): Promise<Set<string>> {
    if (symbolProfileIds.length === 0) {
      return new Set();
    }

    const symbolProfiles = await this.prismaService.symbolProfile.findMany({
      select: {
        id: true
      },
      where: {
        activities: {
          some: {
            user: {
              subscriptions: {
                some: {
                  expiresAt: {
                    gt: new Date()
                  }
                }
              }
            }
          }
        },
        id: {
          in: symbolProfileIds
        }
      }
    });

    return new Set(
      symbolProfiles.map(({ id }) => {
        return id;
      })
    );
  }

  private validateAssetProfileIdentifierUpdate({
    dataSource,
    symbol,
    ...otherFields
  }: UpdateAssetProfileDto) {
    if (dataSource === undefined && symbol === undefined) {
      return;
    }

    if (dataSource === null || symbol === null || symbol === '') {
      throw new BadRequestException('dataSource and symbol must not be empty');
    }

    const hasOtherFields = Object.values(otherFields).some((value) => {
      return value !== undefined;
    });

    if (hasOtherFields) {
      throw new BadRequestException(
        'dataSource and symbol must not be combined with other fields'
      );
    }

    if (dataSource === undefined) {
      throw new BadRequestException('symbol must be combined with dataSource');
    }

    if (symbol === undefined && dataSource !== DataSource.MANUAL) {
      throw new BadRequestException(
        `dataSource must be combined with symbol, except for ${DataSource.MANUAL}`
      );
    }
  }
}
