import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { DateQuery } from '@ghostfolio/api/services/portfolio/interfaces/date-query.interface';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import {
  lockSharedProperties,
  stageSharedPropertyRevision
} from '@ghostfolio/api/services/property/property-coordination';
import {
  DEFAULT_CURRENCY,
  DERIVED_CURRENCIES,
  DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT,
  PROPERTY_BENCHMARKS,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import {
  canDeleteAssetProfile,
  getAssetProfileIdentifier,
  getCurrencyFromSymbol,
  getStartOfUtcDate,
  resetHours
} from '@ghostfolio/common/helper';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import {
  DataSource,
  MarketData,
  MarketDataState,
  Prisma,
  SymbolProfile
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

const HISTORICAL_MARKET_DATA_BATCH_SIZE = 200;

export type HistoricalMarketData = Pick<
  MarketData,
  | 'dataSource'
  | 'date'
  | 'isCarriedForward'
  | 'marketPrice'
  | 'state'
  | 'symbol'
>;

export type SplitWriteBasis = AssetProfileIdentifier & {
  profileId: string | null;
  generation: string | null;
  seriesGeneration: string | null;
  pending: boolean;
};

/** Import selections include the persisted metadata, not provider estimates. */
export type ImportProfileBasis = SplitWriteBasis & {
  profileCurrency: string | null;
  profileIsin: string | null;
  profileName: string | null;
  profileUserId: string | null;
};

/** A synthesized USD/derived quote depends on its root from the same
 * provider. Historical acquisition also emits the derived result under
 * the root provider's identity. USX is constant and has no root read. */
export function marketAcquisitionIdentifiers(
  identifier: AssetProfileIdentifier
): AssetProfileIdentifier[] {
  const { dataSource, symbol } = identifier;
  const mapping = DERIVED_CURRENCIES.find(
    ({ currency }) => symbol === `${DEFAULT_CURRENCY}${currency}`
  );
  return mapping
    ? [
        identifier,
        { dataSource, symbol: `${DEFAULT_CURRENCY}${mapping.rootCurrency}` }
      ]
    : [identifier];
}

@Injectable()
export class MarketDataService {
  public constructor(
    private readonly prismaService: PrismaService,
    @Optional() private readonly configurationService?: ConfigurationService
  ) {}

  public get isSplitCoordinationEnabled(): boolean {
    return (
      this.configurationService?.get('GHOSTFOLIO_NG') === true &&
      this.configurationService?.get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      ) === true
    );
  }

  // Capture before the provider call. The result is a basis, not a lock.
  public async captureSplitWriteFence(
    identifiers: AssetProfileIdentifier[],
    prisma: Prisma.TransactionClient = this.prismaService
  ): Promise<SplitWriteBasis[]> {
    const bases = await this.captureImportProfileBases(identifiers, prisma);
    return bases.map(
      ({
        dataSource,
        symbol,
        profileId,
        generation,
        seriesGeneration,
        pending
      }) => ({
        dataSource,
        symbol,
        profileId,
        generation,
        seriesGeneration,
        pending
      })
    );
  }

  /** One database statement captures the identity, generations and metadata. */
  public async captureImportProfileBases(
    identifiers: AssetProfileIdentifier[],
    prisma: Prisma.TransactionClient = this.prismaService
  ): Promise<ImportProfileBasis[]> {
    if (!identifiers.length) return [];
    const keys = identifiers.map(({ dataSource, symbol }) => ({
      dataSource,
      symbol
    }));
    return prisma.$queryRaw<ImportProfileBasis[]>`
      SELECT DISTINCT i."dataSource", i.symbol, p."id" AS "profileId",
        a."generation"::text AS generation, s."generation"::text AS "seriesGeneration",
        COALESCE(a."pending", false) AS pending,
        p."currency" AS "profileCurrency", p."isin" AS "profileIsin",
        p."name" AS "profileName", p."userId" AS "profileUserId"
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb)
        AS i("dataSource" text, symbol text)
      LEFT JOIN "SymbolProfile" p ON p."dataSource"::text = i."dataSource" AND p."symbol" = i.symbol
      LEFT JOIN "PortfolioSplitAdjustment" a ON a."symbolProfileId" = p."id"
      LEFT JOIN "PortfolioMarketSeriesGeneration" s ON s."dataSource" = i."dataSource" AND s."symbol" = i.symbol
    `;
  }

  /** Persist ordinary historical observations under their original basis. */
  public async upsertHistoricalData({
    data,
    writeFence,
    includeDerivedDependencies = false
  }: {
    data: HistoricalMarketData[];
    writeFence?: readonly SplitWriteBasis[];
    includeDerivedDependencies?: boolean;
  }): Promise<void> {
    if (data.length === 0) {
      return;
    }

    const keys = new Set<string>();

    for (const { dataSource, date, symbol } of data) {
      const key = JSON.stringify([dataSource, symbol, date.toISOString()]);

      if (keys.has(key)) {
        throw new Error('Duplicate historical market data observation');
      }

      keys.add(key);
    }

    const write = async (prisma: Prisma.TransactionClient) => {
      for (
        let offset = 0;
        offset < data.length;
        offset += HISTORICAL_MARKET_DATA_BATCH_SIZE
      ) {
        const batch = data.slice(
          offset,
          offset + HISTORICAL_MARKET_DATA_BATCH_SIZE
        );

        const values = batch.map(
          ({
            dataSource,
            date,
            isCarriedForward,
            marketPrice,
            state,
            symbol
          }) => {
            return Prisma.sql`(
              ${randomUUID()},
              ${dataSource}::"DataSource",
              ${symbol},
              ${date},
              ${marketPrice},
              ${isCarriedForward},
              ${state}::"MarketDataState"
            )`;
          }
        );

        await prisma.$executeRaw`
          INSERT INTO "MarketData" (
            "id",
            "dataSource",
            "symbol",
            "date",
            "marketPrice",
            "isCarriedForward",
            "state"
          )
          VALUES ${Prisma.join(values)}
          ON CONFLICT ("dataSource", "symbol", "date")
          DO UPDATE SET
            "marketPrice" = EXCLUDED."marketPrice",
            "isCarriedForward" = EXCLUDED."isCarriedForward",
            "state" = EXCLUDED."state"
        `;
      }
    };

    if (writeFence || this.isSplitCoordinationEnabled) {
      // Historical observations were acquired externally. A new basis
      // captured here could incorrectly authorize stale provider results.
      if (!writeFence) {
        throw new ConflictException(
          'Historical market data requires its original write fence'
        );
      }

      const identifiers = [
        ...new Map(
          data
            .flatMap(({ dataSource, symbol }) => {
              const identifier = { dataSource, symbol };
              return includeDerivedDependencies
                ? marketAcquisitionIdentifiers(identifier)
                : [identifier];
            })
            .map((item) => [getAssetProfileIdentifier(item), item] as const)
        ).values()
      ];

      await this.withSplitWriteFences({
        identifiers,
        fence: writeFence,
        write
      });

      return;
    }

    await this.prismaService.$transaction(write);
  }

  private async lockSplitBasis(
    prisma: Prisma.TransactionClient,
    identifiers: AssetProfileIdentifier[]
  ): Promise<void> {
    const [result] = await prisma.$queryRaw<{ locked: boolean }[]>`
      SELECT portfolio_snapshot_lock_market_basis(${JSON.stringify(identifiers)}::jsonb) AS locked
    `;
    if (!result?.locked) throw new Error('Market data basis lock unavailable');
  }

  private async validateSplitWriteFence(
    prisma: Prisma.TransactionClient,
    identifiers: AssetProfileIdentifier[],
    fence: readonly SplitWriteBasis[],
    skipSuperseded = false
  ): Promise<Set<string>> {
    // Read again in a separate READ COMMITTED statement, after the lock.
    // A generation that completed during the provider call is still stale.
    await this.lockSplitBasis(prisma, identifiers);
    const before = new Map(
      fence.map((basis) => [getAssetProfileIdentifier(basis), basis])
    );
    const current = await this.captureSplitWriteFence(identifiers, prisma);
    const allowed = new Set<string>();
    for (const basis of current) {
      const key = getAssetProfileIdentifier(basis);
      const original = before.get(key);
      if (
        original &&
        !original.pending &&
        !basis.pending &&
        original.profileId === basis.profileId &&
        original.generation === basis.generation &&
        original.seriesGeneration === basis.seriesGeneration
      ) {
        allowed.add(key);
      }
    }
    if (
      !skipSuperseded &&
      identifiers.some((item) => !allowed.has(getAssetProfileIdentifier(item)))
    ) {
      throw new ConflictException(
        'Superseded or pending market data split basis'
      );
    }
    return allowed;
  }

  public async withSplitWriteFence<T>({
    identifier,
    fence,
    write
  }: {
    identifier: AssetProfileIdentifier;
    fence: readonly SplitWriteBasis[];
    write: (prisma: Prisma.TransactionClient) => Promise<T>;
  }): Promise<T> {
    return this.withSplitWriteFences({
      identifiers: [identifier],
      fence,
      write
    });
  }

  public async withSplitWriteFences<T>({
    identifiers,
    fence,
    write
  }: {
    identifiers: AssetProfileIdentifier[];
    fence: readonly SplitWriteBasis[];
    write: (prisma: Prisma.TransactionClient) => Promise<T>;
  }): Promise<T> {
    return this.prismaService.$transaction(
      async (prisma) => {
        await this.validateSplitWriteFence(prisma, identifiers, fence);
        return write(prisma);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
      }
    );
  }

  /**
   * Serialize a split mutation with identifier changes and ordinary price
   * writes. Unlike a price write, an explicit split mutation may supersede
   * an already pending generation. Recheck the authorized profile identity
   * after locking, not just the provider/symbol passed by the controller.
   */
  public async withSplitProfileMutation<T>({
    identifier,
    symbolProfileId,
    write
  }: {
    identifier: AssetProfileIdentifier;
    symbolProfileId: string;
    write: (prisma: Prisma.TransactionClient) => Promise<T>;
  }): Promise<T> {
    return this.prismaService.$transaction(
      async (prisma) => {
        await this.lockSplitBasis(prisma, [identifier]);
        await this.lockCoordinatedProfile(prisma, symbolProfileId, identifier);
        return write(prisma);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
      }
    );
  }

  /** The caller already owns the market basis lock. Lock the profile row
   * before rechecking dependent activities/watchlists or moving its identity. */
  public async lockCoordinatedProfile(
    prisma: Prisma.TransactionClient,
    profileId: string,
    { dataSource, symbol }: AssetProfileIdentifier
  ): Promise<void> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "SymbolProfile"
      WHERE "id" = ${profileId} AND "dataSource"::text = ${dataSource}
        AND "symbol" = ${symbol}
      FOR UPDATE
    `;
    if (rows.length !== 1) {
      throw new ConflictException(
        'The asset profile changed; reload it before editing'
      );
    }
  }

  /** A ready identity change must not let an old acquisition pass an ABA
   * check after a rename round trip. This is a ready basis, not a split job. */
  public async rotateReadyMarketBasis(
    prisma: Prisma.TransactionClient,
    symbolProfileId: string
  ): Promise<void> {
    const current = await prisma.portfolioSplitAdjustment.findUnique({
      where: { symbolProfileId },
      select: { pending: true }
    });
    if (current?.pending) {
      throw new ConflictException(
        'A pending split basis cannot be marked ready by an administrative mutation'
      );
    }
    const generation = randomUUID();
    const changedAt = new Date();
    await prisma.portfolioSplitAdjustment.upsert({
      where: { symbolProfileId },
      create: { symbolProfileId, generation, changedAt, pending: false },
      update: { generation, changedAt, pending: false, lastAttemptAt: null }
    });
  }

  /** Rotate only on a destructive or identity-changing mutation. The caller
   * must own the market basis locks for all affected identifiers before any
   * database mutation. The token is retained even without a SymbolProfile. */
  public async rotateMarketSeriesBasis(
    prisma: Prisma.TransactionClient,
    identifiers: AssetProfileIdentifier[]
  ): Promise<void> {
    if (!identifiers.length) return;
    await prisma.$queryRaw`
      SELECT portfolio_snapshot_rotate_market_series(${JSON.stringify(identifiers)}::jsonb)::text AS rotated
    `;
  }

  /** Atomically remove an unused profile and its prices, or an explicitly
   * selected custom currency. Automatic activity cleanup must not modify
   * the global custom-currency configuration. Returns true only for an
   * explicitly removed custom currency, whose FX refresh is post-commit. */
  public async deleteCoordinatedProfileData({
    identifier,
    expectedProfileId,
    allowCustomCurrencyRemoval = false
  }: {
    identifier: AssetProfileIdentifier;
    expectedProfileId?: string;
    allowCustomCurrencyRemoval?: boolean;
  }): Promise<boolean> {
    const fence = await this.captureSplitWriteFence([identifier]);
    if (fence.length !== 1) {
      throw new ConflictException(
        'The market data basis could not be verified'
      );
    }
    const profileId = fence[0].profileId;
    if (expectedProfileId !== undefined && profileId !== expectedProfileId) {
      throw new ConflictException(
        'The asset profile changed; reload it before deleting'
      );
    }
    return this.withSplitWriteFence({
      identifier,
      fence,
      write: async (prisma) => {
        await lockSharedProperties(prisma);
        if (profileId) {
          await this.lockCoordinatedProfile(prisma, profileId, identifier);
        }
        const profile = profileId
          ? await prisma.symbolProfile.findUniqueOrThrow({
              where: { id: profileId },
              include: {
                _count: { select: { activities: true, watchedBy: true } }
              }
            })
          : null;
        // Inspect current persisted properties, not a cached administrative
        // view, and lock existing property rows during this transaction.
        const properties = await prisma.$queryRaw<
          { key: string; value: string }[]
        >`
        SELECT "key", "value" FROM "Property"
        WHERE "key" IN (${PROPERTY_BENCHMARKS}, ${PROPERTY_CURRENCIES})
        ORDER BY "key" FOR UPDATE
      `;
        const readArray = (key: string): unknown[] => {
          const property = properties.find((item) => item.key === key);
          try {
            const parsed: unknown = property ? JSON.parse(property.value) : [];
            if (Array.isArray(parsed)) return parsed;
          } catch {
            /* Invalid persisted administrative configuration. */
          }
          throw new ConflictException('Invalid administrative configuration');
        };
        const benchmarks = readArray(PROPERTY_BENCHMARKS);
        const currencies = readArray(PROPERTY_CURRENCIES);
        if (
          !benchmarks.every(
            (item) =>
              typeof item === 'object' &&
              item !== null &&
              'symbolProfileId' in item &&
              typeof item.symbolProfileId === 'string'
          ) ||
          !currencies.every((item) => typeof item === 'string')
        ) {
          throw new ConflictException('Invalid administrative configuration');
        }
        if (
          profile &&
          !canDeleteAssetProfile({
            activitiesCount: profile._count.activities,
            watchedByCount: profile._count.watchedBy,
            symbol: profile.symbol,
            isBenchmark: benchmarks.some(
              (item) =>
                (item as { symbolProfileId: string }).symbolProfileId ===
                profile.id
            )
          })
        ) {
          throw new ForbiddenException();
        }
        const currency = getCurrencyFromSymbol(identifier.symbol);
        const isCustomCurrency = currencies.includes(currency);
        if (!profile && !isCustomCurrency) {
          throw new NotFoundException('The asset profile does not exist');
        }
        if (isCustomCurrency && !allowCustomCurrencyRemoval) {
          return false;
        }
        await prisma.marketData.deleteMany({ where: identifier });
        await this.rotateMarketSeriesBasis(prisma, [identifier]);
        if (isCustomCurrency) {
          // Preserve the established custom-currency behavior: remove the
          // configured currency and its prices, rather than deleting a profile.
          await prisma.property.update({
            where: { key: PROPERTY_CURRENCIES },
            data: {
              value: JSON.stringify(
                currencies.filter((item) => item !== currency)
              )
            }
          });
          await stageSharedPropertyRevision(prisma);
          if (profileId) await this.rotateReadyMarketBasis(prisma, profileId);
        } else if (profile) {
          await prisma.symbolProfile.delete({ where: { id: profile.id } });
        } else {
          throw new NotFoundException('The asset profile does not exist');
        }
        return isCustomCurrency;
      }
    });
  }

  public async deleteMany({ dataSource, symbol }: AssetProfileIdentifier) {
    const identifier = { dataSource, symbol };
    if (this.isSplitCoordinationEnabled) {
      const fence = await this.captureSplitWriteFence([identifier]);
      return this.withSplitWriteFence({
        identifier,
        fence,
        write: async (prisma) => {
          const deleted = await prisma.marketData.deleteMany({
            where: identifier
          });
          // Even an empty-series deletion must invalidate an old acquisition.
          await this.rotateMarketSeriesBasis(prisma, [identifier]);
          return deleted;
        }
      });
    }
    return this.prismaService.marketData.deleteMany({ where: identifier });
  }

  public async get({
    dataSource,
    date = new Date(),
    symbol,
    transaction
  }: DataGatheringItem & {
    transaction?: Prisma.TransactionClient;
  }): Promise<MarketData | null> {
    const prisma = transaction ?? this.prismaService;

    return prisma.marketData.findFirst({
      where: {
        dataSource,
        symbol,
        date: resetHours(date)
      }
    });
  }

  public async getLatest({
    dataSource,
    symbol
  }: AssetProfileIdentifier): Promise<MarketData | null> {
    return this.prismaService.marketData.findFirst({
      orderBy: [{ date: 'desc' }],
      where: {
        dataSource,
        symbol
      }
    });
  }

  public async getMax({ dataSource, symbol }: AssetProfileIdentifier) {
    return this.prismaService.marketData.findFirst({
      select: {
        date: true,
        marketPrice: true
      },
      orderBy: [
        {
          marketPrice: 'desc'
        }
      ],
      where: {
        dataSource,
        symbol
      }
    });
  }

  public async getRange({
    assetProfileIdentifiers,
    dateQuery,
    skip,
    take,
    transaction
  }: {
    assetProfileIdentifiers: AssetProfileIdentifier[];
    dateQuery: DateQuery;
    skip?: number;
    take?: number;
    transaction?: Prisma.TransactionClient;
  }): Promise<MarketData[]> {
    const prisma = transaction ?? this.prismaService;

    return prisma.marketData.findMany({
      skip,
      take,
      orderBy: [
        {
          date: 'asc'
        },
        {
          symbol: 'asc'
        }
      ],
      where: {
        date: dateQuery,
        OR: assetProfileIdentifiers.map(({ dataSource, symbol }) => {
          return {
            dataSource,
            symbol
          };
        })
      }
    });
  }

  public async getRangeCount({
    assetProfileIdentifiers,
    dateQuery,
    transaction
  }: {
    assetProfileIdentifiers: AssetProfileIdentifier[];
    dateQuery: DateQuery;
    transaction?: Prisma.TransactionClient;
  }): Promise<number> {
    const prisma = transaction ?? this.prismaService;

    return prisma.marketData.count({
      where: {
        date: dateQuery,
        OR: assetProfileIdentifiers.map(({ dataSource, symbol }) => {
          return {
            dataSource,
            symbol
          };
        })
      }
    });
  }

  public async marketDataItems(params: {
    select?: Prisma.MarketDataSelectScalar;
    skip?: number;
    take?: number;
    cursor?: Prisma.MarketDataWhereUniqueInput;
    where?: Prisma.MarketDataWhereInput;
    orderBy?: Prisma.MarketDataOrderByWithRelationInput;
  }): Promise<MarketData[]> {
    const { select, skip, take, cursor, where, orderBy } = params;

    return this.prismaService.marketData.findMany({
      select,
      cursor,
      orderBy,
      skip,
      take,
      where
    });
  }

  /**
   * Atomically replace market data for a symbol within a date range.
   * Deletes existing data in the range and inserts new data within a single
   * transaction to prevent data loss if the operation fails.
   */
  public async replaceForSymbol({
    data,
    dataSource,
    symbol,
    writeFence,
    includeDerivedDependencies = false
  }: AssetProfileIdentifier & {
    data: Prisma.MarketDataUpdateInput[];
    includeDerivedDependencies?: boolean;
    writeFence?: readonly SplitWriteBasis[];
  }) {
    await this.prismaService.$transaction(
      async (prisma) => {
        if (writeFence) {
          await this.validateSplitWriteFence(
            prisma,
            includeDerivedDependencies
              ? marketAcquisitionIdentifiers({ dataSource, symbol })
              : [{ dataSource, symbol }],
            writeFence
          );
        }
        if (data.length > 0) {
          let minTime = Infinity;
          let maxTime = -Infinity;

          for (const { date } of data) {
            const time = (date as Date).getTime();

            if (time < minTime) {
              minTime = time;
            }

            if (time > maxTime) {
              maxTime = time;
            }
          }

          const minDate = new Date(minTime);
          const maxDate = new Date(maxTime);

          await prisma.marketData.deleteMany({
            where: {
              dataSource,
              symbol,
              date: {
                gte: minDate,
                lte: maxDate
              }
            }
          });

          await prisma.marketData.createMany({
            data: data.map(
              ({ date, isCarriedForward, marketPrice, state }) => ({
                dataSource,
                symbol,
                date: date as Date,
                isCarriedForward: isCarriedForward as boolean,
                marketPrice: marketPrice as number,
                state: state as MarketDataState
              })
            ),
            skipDuplicates: true
          });
        }
      },
      {
        timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT,
        ...(writeFence
          ? { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
          : {})
      }
    );
  }

  /** Persist a validated split history and complete only its own generation. */
  public async replaceForSplitAdjustment({
    data,
    dataSource,
    generation,
    symbol,
    symbolProfileId
  }: AssetProfileIdentifier & {
    data: { date: Date; isCarriedForward: boolean; marketPrice: number }[];
    generation: string;
    symbolProfileId: string;
  }): Promise<void> {
    if (dataSource === 'MANUAL' || dataSource === 'RAPID_API' || !data.length) {
      throw new Error('Unsupported or empty split adjustment history');
    }

    const today = getStartOfUtcDate(new Date());
    const tomorrow = new Date(today.getTime() + 86400000);
    const dates = new Set<number>();
    for (const { date, marketPrice } of data) {
      const time = date.getTime();
      if (
        !Number.isFinite(time) ||
        time % 86400000 !== 0 ||
        time >= today.getTime() ||
        !Number.isFinite(marketPrice) ||
        marketPrice <= 0 ||
        dates.has(time)
      ) {
        throw new Error('Invalid split adjustment history');
      }
      dates.add(time);
    }
    if (data.every(({ isCarriedForward }) => isCarriedForward)) {
      throw new Error('Split adjustment history has no provider observations');
    }

    await this.prismaService.$transaction(
      async (prisma) => {
        // Acquire the same short-lived instrument lock as ordinary writers
        // and split mutations, before taking the generation row lock.
        await this.lockSplitBasis(prisma, [{ dataSource, symbol }]);
        // The compare-and-set takes the generation row lock. Its update is
        // invisible outside this transaction until the price writes commit.
        const [result] = await prisma.$queryRaw<{ completed: boolean }[]>`
          SELECT portfolio_snapshot_complete_split_adjustment(
            ${symbolProfileId}, ${generation}::uuid
          ) AS completed
        `;
        if (!result?.completed) {
          throw new Error('Superseded split adjustment generation');
        }

        const profile = await prisma.symbolProfile.findUniqueOrThrow({
          where: { id: symbolProfileId },
          select: { dataSource: true, symbol: true }
        });
        if (profile.dataSource !== dataSource || profile.symbol !== symbol) {
          throw new Error('Split adjustment instrument mismatch');
        }

        const existing = await prisma.marketData.findMany({
          where: { dataSource, symbol, date: { lt: today } },
          select: { date: true }
        });
        // The replacement series is canonical UTC daily history. Older
        // versions could store multiple observations at non-midnight UTC
        // timestamps. Require coverage of every stored UTC day; only then
        // replace all of its legacy rows atomically. Do not copy their prices.
        if (
          existing.some(
            ({ date }) => !dates.has(getStartOfUtcDate(date).getTime())
          )
        ) {
          throw new Error('Incomplete split adjustment history');
        }

        // A past INTRADAY row is also history and must be covered by the
        // replacement. Today's stored quote predates certification and must
        // be reacquired; never preserve it as an implicitly adjusted price.
        await prisma.marketData.deleteMany({
          where: { dataSource, symbol, date: { lt: tomorrow } }
        });
        await prisma.marketData.createMany({
          data: data.map(({ date, isCarriedForward, marketPrice }) => ({
            dataSource,
            symbol,
            date,
            isCarriedForward,
            marketPrice,
            state: 'CLOSE'
          }))
        });
      },
      { timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT }
    );
  }

  public updateAssetProfileIdentifier(
    oldAssetProfileIdentifier: AssetProfileIdentifier,
    newAssetProfileIdentifier: AssetProfileIdentifier
  ) {
    return this.prismaService.marketData.updateMany({
      data: {
        dataSource: newAssetProfileIdentifier.dataSource,
        symbol: newAssetProfileIdentifier.symbol
      },
      where: {
        dataSource: oldAssetProfileIdentifier.dataSource,
        symbol: oldAssetProfileIdentifier.symbol
      }
    });
  }

  /** Revalidate a selection inside the caller's existing transaction. Acquire
   * all advisory locks together before locking profile rows, including absent
   * destinations. A missing profile must never be silently rebound. */
  public async lockImportedProfiles(
    prisma: Prisma.TransactionClient,
    bases: readonly ImportProfileBasis[],
    userId: string
  ): Promise<Map<string, SymbolProfile | null>> {
    const profiles = new Map<string, SymbolProfile | null>();
    if (!bases.length) return profiles;
    const identifiers = bases.map(({ dataSource, symbol }) => ({
      dataSource,
      symbol
    }));
    if (
      new Set(identifiers.map(getAssetProfileIdentifier)).size !== bases.length
    ) {
      throw new ConflictException('Duplicate imported profile basis');
    }
    await this.validateSplitWriteFence(prisma, identifiers, bases);
    for (const basis of [...bases].sort((a, b) =>
      getAssetProfileIdentifier(a).localeCompare(getAssetProfileIdentifier(b))
    )) {
      const key = getAssetProfileIdentifier(basis);
      if (basis.profileId === null) {
        profiles.set(key, null);
        continue;
      }
      await this.lockCoordinatedProfile(prisma, basis.profileId, basis);
      const profile = await prisma.symbolProfile.findUniqueOrThrow({
        where: { id: basis.profileId }
      });
      if (
        profile.currency !== basis.profileCurrency ||
        profile.isin !== basis.profileIsin ||
        (basis.dataSource === DataSource.MANUAL &&
          profile.name !== basis.profileName) ||
        profile.userId !== basis.profileUserId ||
        (profile.userId !== null && profile.userId !== userId)
      ) {
        throw new ConflictException(
          'The imported asset profile metadata changed or is inaccessible'
        );
      }
      profiles.set(key, profile);
    }
    return profiles;
  }

  /** Create a profile and initial prices atomically. Return its new basis
   * from inside the transaction, not by resolving the symbol after commit. */
  public async createImportedProfile({
    assetProfile,
    data,
    basis,
    userId
  }: {
    assetProfile: Prisma.SymbolProfileCreateInput;
    data: Prisma.MarketDataUpdateInput[];
    basis: ImportProfileBasis;
    userId: string;
  }): Promise<ImportProfileBasis> {
    const identifier = {
      dataSource: assetProfile.dataSource,
      symbol: assetProfile.symbol
    };
    if (
      basis.profileId !== null ||
      getAssetProfileIdentifier(basis) !== getAssetProfileIdentifier(identifier)
    ) {
      throw new ConflictException('Invalid imported profile creation basis');
    }
    this.validateImportedPrices(basis, data);
    return this.prismaService.$transaction(
      async (prisma) => {
        await this.lockImportedProfiles(prisma, [basis], userId);
        const profile = await prisma.symbolProfile.create({
          data: assetProfile
        });
        await Promise.all(this.buildUpserts(prisma, data));
        const [created] = await this.captureImportProfileBases(
          [identifier],
          prisma
        );
        if (
          created?.profileId !== profile.id ||
          (created.profileUserId !== null && created.profileUserId !== userId)
        ) {
          throw new ConflictException(
            'The imported profile could not be verified'
          );
        }
        return created;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
      }
    );
  }

  /** Caller holds the coordinated identity locks and has verified freshness. */
  public async createImportedProfileInTransaction({
    transaction,
    assetProfile,
    basis,
    userId
  }: {
    transaction: Prisma.TransactionClient;
    assetProfile: Prisma.SymbolProfileCreateInput;
    basis: ImportProfileBasis;
    userId: string;
  }): Promise<SymbolProfile> {
    if (
      basis.profileId !== null ||
      basis.pending ||
      getAssetProfileIdentifier(basis) !==
        getAssetProfileIdentifier(assetProfile)
    ) {
      throw new ConflictException('Invalid imported profile creation basis');
    }
    const profile = await transaction.symbolProfile.create({
      data: assetProfile
    });
    const [created] = await this.captureImportProfileBases(
      [assetProfile],
      transaction
    );
    if (
      created?.profileId !== profile.id ||
      created.pending ||
      (created.profileUserId !== null && created.profileUserId !== userId)
    ) {
      throw new ConflictException('The imported profile could not be verified');
    }
    return profile;
  }

  public async updateImportedPrices({
    basis,
    data,
    userId
  }: {
    basis: ImportProfileBasis;
    data: Prisma.MarketDataUpdateInput[];
    userId: string;
  }): Promise<MarketData[]> {
    if (!basis.profileId) {
      throw new ConflictException(
        'An imported price update requires an existing profile'
      );
    }
    this.validateImportedPrices(basis, data);
    if (!data.length) return [];
    return this.prismaService.$transaction(
      async (prisma) => {
        await this.lockImportedProfiles(prisma, [basis], userId);
        return Promise.all(this.buildUpserts(prisma, data));
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
      }
    );
  }

  private validateImportedPrices(
    basis: ImportProfileBasis,
    data: Prisma.MarketDataUpdateInput[]
  ): void {
    if (
      data.some(
        (value) =>
          value.dataSource !== basis.dataSource || value.symbol !== basis.symbol
      )
    ) {
      throw new ConflictException(
        'Imported prices do not match their profile basis'
      );
    }
  }

  private buildUpserts(
    prisma: Prisma.TransactionClient,
    values: Prisma.MarketDataUpdateInput[]
  ) {
    return values.map(
      ({ dataSource, date, isCarriedForward, marketPrice, symbol, state }) => {
        return prisma.marketData.upsert({
          create: {
            dataSource: dataSource as DataSource,
            date: date as Date,
            isCarriedForward: isCarriedForward as boolean,
            marketPrice: marketPrice as number,
            state: state as MarketDataState,
            symbol: symbol as string
          },
          update: {
            isCarriedForward: (isCarriedForward ?? false) as boolean,
            marketPrice: marketPrice as number,
            state: state as MarketDataState
          },
          where: {
            dataSource_symbol_date: {
              dataSource: dataSource as DataSource,
              date: date as Date,
              symbol: symbol as string
            }
          }
        });
      }
    );
  }

  /**
   * Upsert market data by imitating missing upsertMany functionality
   * with $transaction. Optionally delete market data in the same transaction.
   */
  public async updateMany({
    data,
    whereToDelete,
    writeFence,
    skipSuperseded = false,
    includeDerivedDependencies = false
  }: {
    data: Prisma.MarketDataUpdateInput[];
    includeDerivedDependencies?: boolean;
    whereToDelete?: Prisma.MarketDataWhereInput;
    writeFence?: readonly SplitWriteBasis[];
    skipSuperseded?: boolean;
  }): Promise<MarketData[]> {
    if (writeFence || this.isSplitCoordinationEnabled) {
      if (!data.length) {
        if (whereToDelete)
          throw new Error('Fenced market data deletion requires updates');
        return [];
      }
      const identifiers = data.map(({ dataSource, symbol }) => ({
        dataSource: dataSource as DataSource,
        symbol: symbol as string
      }));
      const uniqueIdentifiers = [
        ...new Map(
          identifiers.map((item) => [getAssetProfileIdentifier(item), item])
        ).values()
      ];
      // The public bulk-price endpoint may delete explicitly identified legacy
      // timestamps. Do not accept arbitrary Prisma predicates under a fence
      // covering only the instruments being updated.
      if (whereToDelete) {
        const keys = Object.keys(whereToDelete).sort().join(',');
        const date = whereToDelete.date;
        if (
          skipSuperseded ||
          uniqueIdentifiers.length !== 1 ||
          keys !== 'dataSource,date,symbol' ||
          whereToDelete.dataSource !== uniqueIdentifiers[0].dataSource ||
          whereToDelete.symbol !== uniqueIdentifiers[0].symbol ||
          !date ||
          typeof date !== 'object' ||
          date instanceof Date ||
          Object.keys(date).join(',') !== 'in' ||
          !Array.isArray(date.in) ||
          date.in.some(
            (value) =>
              !(value instanceof Date) || !Number.isFinite(value.getTime())
          )
        ) {
          throw new Error('Unsafe fenced market data deletion');
        }
      }
      // Explicit administrative/import prices are not provider results. Capture
      // their basis at entry; automatic acquisition callers must continue to
      // supply the basis captured before their external request.
      const dependencies = (item: AssetProfileIdentifier) =>
        includeDerivedDependencies
          ? marketAcquisitionIdentifiers(item)
          : [item];
      const lockIdentifiers = [
        ...new Map(
          uniqueIdentifiers
            .flatMap(dependencies)
            .map((item) => [getAssetProfileIdentifier(item), item])
        ).values()
      ];
      const fence =
        writeFence ?? (await this.captureSplitWriteFence(lockIdentifiers));
      return this.prismaService.$transaction(
        async (prisma) => {
          const allowed = await this.validateSplitWriteFence(
            prisma,
            lockIdentifiers,
            fence,
            skipSuperseded
          );
          const values = data.filter((_, i) =>
            dependencies(identifiers[i]).every((item) =>
              allowed.has(getAssetProfileIdentifier(item))
            )
          );
          if (whereToDelete)
            await prisma.marketData.deleteMany({ where: whereToDelete });
          return Promise.all(this.buildUpserts(prisma, values));
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
        }
      );
    }

    const upsertPromises = this.buildUpserts(this.prismaService, data);
    if (!whereToDelete) {
      return this.prismaService.$transaction(upsertPromises);
    }

    const [, ...marketData] = await this.prismaService.$transaction([
      this.prismaService.marketData.deleteMany({ where: whereToDelete }),
      ...upsertPromises
    ]);

    return marketData;
  }
}
