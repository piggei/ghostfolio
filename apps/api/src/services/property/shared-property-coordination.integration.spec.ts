import { AdminService } from '@ghostfolio/api/app/endpoints/admin/admin.service';
import { AssetProfilesService } from '@ghostfolio/api/app/endpoints/asset-profiles/asset-profiles.service';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { RedisCacheModule } from '@ghostfolio/api/services/redis-cache/redis-cache.module';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import {
  DEFAULT_CURRENCY,
  PROPERTY_BENCHMARKS,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import {
  getAssetProfileIdentifier,
  getStartOfUtcDate
} from '@ghostfolio/common/helper';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, Prisma, Property } from '@prisma/client';
import { randomInt, randomUUID } from 'node:crypto';

import {
  putSharedProperty,
  readBenchmarkProperty,
  stageSharedPropertyRevision
} from './property-coordination';
import { PropertyService } from './property.service';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const latch = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};
const waitForEntry = (
  entered: ReturnType<typeof latch>,
  operation: Promise<unknown>
) =>
  Promise.race([
    entered.promise,
    operation.then(() => {
      throw new Error('Operation completed before entering the test barrier');
    })
  ]);
const makeQuotes = ({ items }: { items: AssetProfileIdentifier[] }) =>
  Object.fromEntries(
    items.map((item) => [getAssetProfileIdentifier(item), { marketPrice: 105 }])
  );

(enabled ? describe : describe.skip)(
  'Shared property mutations across PostgreSQL and Redis instances',
  () => {
    let moduleA: TestingModule;
    let moduleB: TestingModule;
    let prismaA: PrismaService;
    let prismaB: PrismaService;
    let cacheA: RedisCacheService;
    let cacheB: RedisCacheService;
    let propertiesA: PropertyService;
    let propertiesB: PropertyService;
    let marketA: MarketDataService;
    let marketB: MarketDataService;
    let benchmarkA: BenchmarkService;
    let benchmarkB: BenchmarkService;
    let quotesA: jest.Mock;
    let quotesB: jest.Mock;
    let originalProperties: Property[] | undefined;
    const profileIds: string[] = [];
    const userIds: string[] = [];
    const privateSymbols: string[] = [];
    const symbols: string[] = [];
    const cacheKeys = new Set<string>();
    const sharedKeys = [PROPERTY_BENCHMARKS, PROPERTY_CURRENCIES];
    const config = {
      get: (key: string) =>
        [
          'GHOSTFOLIO_NG',
          'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
        ].includes(key)
    } as never;
    const date = new Date('2026-10-01T00:00:00.000Z');

    const revision = async () => {
      const [row] = await prismaA.$queryRaw<{ revision: string }[]>`
      SELECT encode(sha256(convert_to(COALESCE(string_agg("token"::text, ',' ORDER BY "token"), ''), 'UTF8')), 'hex') AS revision
      FROM "PortfolioSnapshotRevision" WHERE "scope" = 'global'
    `;
      return row.revision;
    };

    const waitForPropertyWaiters = async (count: number) => {
      // Observe actual blocked transactions rather than guessing with a sleep.
      for (let attempt = 0; attempt < 150; attempt++) {
        const [row] = await prismaA.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND classid::bigint = ((hashtextextended('ghostfolio:shared-properties:v1', 0) >> 32) & 4294967295::bigint)
          AND objid::bigint = (hashtextextended('ghostfolio:shared-properties:v1', 0) & 4294967295::bigint)
      `;
        if (row.count >= count) return;
        await delay(20);
      }
      throw new Error(`Expected ${count} shared property lock waiter(s)`);
    };

    const createProfile = async (name: string) => {
      const symbol = `SHARED-PROPERTY-${randomUUID()}`;
      const identifier = { dataSource: DataSource.YAHOO, symbol };
      symbols.push(symbol);
      const profile = await prismaA.symbolProfile.create({
        data: { ...identifier, currency: 'EUR', name }
      });
      profileIds.push(profile.id);
      await prismaA.marketData.create({
        data: { ...identifier, date, marketPrice: 100, state: 'CLOSE' }
      });
      return { ...identifier, id: profile.id };
    };
    const identifier = ({ dataSource, symbol }: AssetProfileIdentifier) => ({
      dataSource,
      symbol
    });
    const readIds = async () =>
      (await readBenchmarkProperty(prismaA))
        .map(({ symbolProfileId }) => symbolProfileId)
        .sort();
    const putBenchmarks = (ids: string[]) =>
      propertiesA.put({
        key: PROPERTY_BENCHMARKS,
        value: JSON.stringify(
          ids.map((symbolProfileId) => ({ symbolProfileId }))
        )
      });
    const currencyList = () =>
      propertiesB.getByKey<string[]>(PROPERTY_CURRENCIES);

    const createCurrencyFixture = async () => {
      // Avoid reusing a historic scope or a series tombstone, even when all
      // prices have already been removed from the isolated database.
      for (let attempt = 0; attempt < 1000; attempt++) {
        const code = `Q${String.fromCharCode(65 + randomInt(26))}${String.fromCharCode(65 + randomInt(26))}`;
        if (code === 'QAR') continue;
        const asset = {
          dataSource: DataSource.YAHOO,
          symbol: `${DEFAULT_CURRENCY}${code}`
        };
        if (
          symbols.includes(asset.symbol) ||
          (await prismaA.marketData.count({ where: asset })) ||
          (await prismaA.symbolProfile.count({ where: asset })) ||
          (await prismaA.portfolioMarketSeriesGeneration.count({
            where: asset
          }))
        )
          continue;
        const [scope] = await prismaA.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
        WHERE scope = portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol})
      `;
        if (scope.count) continue;
        symbols.push(asset.symbol);
        await prismaA.marketData.create({
          data: { ...asset, date, marketPrice: 1.2, state: 'CLOSE' }
        });
        await propertiesA.put({
          key: PROPERTY_CURRENCIES,
          value: JSON.stringify([code])
        });
        return { asset, code };
      }
      throw new Error('No unused isolated FX fixture identity available');
    };

    const waitForMarketWaiter = async (asset: AssetProfileIdentifier) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const [row] = await prismaB.$queryRaw<{ count: number }[]>`
        WITH basis AS (
          SELECT hashtextextended('split-basis:' || portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol}), 0) AS key
        )
        SELECT count(*)::int AS count FROM pg_locks CROSS JOIN basis
        WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND classid::bigint = ((basis.key >> 32) & 4294967295::bigint)
          AND objid::bigint = (basis.key & 4294967295::bigint)
      `;
        if (row.count) return;
        await delay(20);
      }
      throw new Error('Expected a blocked market basis writer');
    };

    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL);
      if (
        url.protocol !== 'postgresql:' ||
        url.hostname !== '127.0.0.1' ||
        url.port !== '5433' ||
        url.pathname !== '/cash_test_mwr' ||
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '6380' ||
        process.env.REDIS_DB !== '0' ||
        process.env.GHOSTFOLIO_NG !== 'true' ||
        process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION !== 'true'
      ) {
        throw new Error(
          'Isolated MWR PostgreSQL and Redis with coordination enabled required'
        );
      }
      moduleA = await Test.createTestingModule({
        imports: [RedisCacheModule]
      }).compile();
      await moduleA.init();
      moduleB = await Test.createTestingModule({
        imports: [RedisCacheModule]
      }).compile();
      await moduleB.init();
      prismaA = moduleA.get(PrismaService);
      prismaB = moduleB.get(PrismaService);
      cacheA = moduleA.get(RedisCacheService);
      cacheB = moduleB.get(RedisCacheService);
      expect(prismaA).not.toBe(prismaB);
      const [identity] = await prismaA.$queryRaw<
        { database: string; port: number }[]
      >`SELECT current_database() AS database, inet_server_port() AS port`;
      expect(identity).toEqual({ database: 'cash_test_mwr', port: 5432 });
      expect(await cacheA.isHealthy()).toBe(true);
      expect(await cacheB.isHealthy()).toBe(true);
      propertiesA = new PropertyService(prismaA, config);
      propertiesB = new PropertyService(prismaB, config);
      marketA = new MarketDataService(prismaA, config);
      marketB = new MarketDataService(prismaB, config);
    }, 30000);

    beforeEach(async () => {
      quotesA = jest.fn(makeQuotes);
      quotesB = jest.fn(makeQuotes);
      benchmarkA = new BenchmarkService(
        { getQuotes: quotesA } as never,
        marketA,
        prismaA,
        propertiesA,
        cacheA,
        new SymbolProfileService(prismaA)
      );
      benchmarkB = new BenchmarkService(
        { getQuotes: quotesB } as never,
        marketB,
        prismaB,
        propertiesB,
        cacheB,
        new SymbolProfileService(prismaB)
      );
      // Preserve the exact existing values (including absent rows), then test
      // against a private empty fixture in the isolated database only.
      originalProperties = await propertiesA.withSharedPropertyTransaction(
        async (tx) => {
          const previous = await tx.property.findMany({
            where: { key: { in: sharedKeys } }
          });
          await tx.property.deleteMany({ where: { key: { in: sharedKeys } } });
          await stageSharedPropertyRevision(tx);
          return previous;
        }
      );
      propertiesB.invalidateCache();
    }, 30000);

    afterEach(async () => {
      jest.restoreAllMocks();
      try {
        if (originalProperties) {
          await propertiesA.withSharedPropertyTransaction(async (tx) => {
            await tx.property.deleteMany({
              where: { key: { in: sharedKeys } }
            });
            for (const property of originalProperties)
              await tx.property.create({ data: property });
            await stageSharedPropertyRevision(tx);
          });
          originalProperties = undefined;
        }
        if (userIds.length) {
          await prismaA.cashEvent.deleteMany({
            where: { userId: { in: userIds } }
          });
          await prismaA.order.deleteMany({
            where: { userId: { in: userIds } }
          });
          await prismaA.user.deleteMany({ where: { id: { in: userIds } } });
          for (const id of userIds)
            await prismaA.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${`user:${id}`}`;
        }
        if (privateSymbols.length) {
          await prismaA.marketData.deleteMany({
            where: {
              dataSource: DataSource.MANUAL,
              symbol: { in: privateSymbols }
            }
          });
          await prismaA.portfolioMarketSeriesGeneration.deleteMany({
            where: {
              dataSource: DataSource.MANUAL,
              symbol: { in: privateSymbols }
            }
          });
          for (const symbol of privateSymbols)
            await prismaA.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = portfolio_snapshot_market_scope('MANUAL', ${symbol})`;
        }
        if (profileIds.length || symbols.length) {
          await prismaA.marketData.deleteMany({
            where: { dataSource: DataSource.YAHOO, symbol: { in: symbols } }
          });
          await prismaA.symbolProfile.deleteMany({
            where: { id: { in: profileIds } }
          });
          await prismaA.portfolioMarketSeriesGeneration.deleteMany({
            where: { dataSource: DataSource.YAHOO, symbol: { in: symbols } }
          });
          for (const id of profileIds)
            await prismaA.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${`asset:${id}`}`;
          for (const symbol of symbols)
            await prismaA.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = portfolio_snapshot_market_scope('YAHOO', ${symbol})`;
        }
      } finally {
        for (const key of cacheKeys) await cacheA.remove(key);
        cacheKeys.clear();
        profileIds.length = 0;
        userIds.length = 0;
        privateSymbols.length = 0;
        symbols.length = 0;
        propertiesB?.invalidateCache();
      }
    }, 30000);

    afterAll(async () => {
      try {
        await moduleB?.close();
      } finally {
        await moduleA?.close();
      }
    }, 30000);

    it('serializes two benchmark additions even if the property row is initially absent', async () => {
      const a = await createProfile('A');
      const b = await createProfile('B');
      const before = await revision();
      const entered = latch(),
        release = latch();
      const holder = propertiesA.withSharedPropertyTransaction(async () => {
        entered.open();
        await release.promise;
      });
      await waitForEntry(entered, holder);
      const results = Promise.allSettled([
        benchmarkA.addBenchmark(identifier(a)),
        benchmarkB.addBenchmark(identifier(b))
      ]);
      try {
        await waitForPropertyWaiters(2);
      } finally {
        release.open();
        await holder;
        await results;
      }
      expect(await results).toEqual([
        { status: 'fulfilled', value: expect.objectContaining({ id: a.id }) },
        { status: 'fulfilled', value: expect.objectContaining({ id: b.id }) }
      ]);
      expect(await readIds()).toEqual([a.id, b.id].sort());
      expect(await revision()).not.toBe(before);
      const c = await createProfile('C');
      await Promise.all([
        benchmarkA.deleteBenchmark(identifier(a)),
        benchmarkB.addBenchmark(identifier(c))
      ]);
      expect(await readIds()).toEqual([b.id, c.id].sort());
    }, 30000);

    it('rejects profile deletion when a benchmark replacement commits while deletion is waiting', async () => {
      const a = await createProfile('A');
      const entered = latch(),
        release = latch();
      const holder = propertiesA.withSharedPropertyTransaction(async (tx) => {
        entered.open();
        await release.promise;
        await putSharedProperty(tx, {
          key: PROPERTY_BENCHMARKS,
          value: JSON.stringify([{ symbolProfileId: a.id }])
        });
      });
      await waitForEntry(entered, holder);
      const result = Promise.allSettled([
        marketB.deleteCoordinatedProfileData({ identifier: identifier(a) })
      ]);
      try {
        await waitForPropertyWaiters(1);
      } finally {
        release.open();
        await holder;
        await result;
      }
      expect(await result).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ status: 403 }) }
      ]);
      expect(await readIds()).toEqual([a.id]);
      expect(
        await prismaA.symbolProfile.findUnique({ where: { id: a.id } })
      ).not.toBeNull();
      expect(await prismaA.marketData.count({ where: identifier(a) })).toBe(1);
    }, 30000);

    it('does not add a benchmark after a coordinated profile deletion commits', async () => {
      const a = await createProfile('A');
      const entered = latch(),
        release = latch();
      const lock = marketA.lockCoordinatedProfile.bind(marketA);
      const spy = jest
        .spyOn(marketA, 'lockCoordinatedProfile')
        .mockImplementationOnce(async (...args) => {
          await lock(...args);
          entered.open();
          await release.promise;
        });
      const deletion = marketA.deleteCoordinatedProfileData({
        identifier: identifier(a)
      });
      // Attach rejection handlers before waiting for the competing transaction.
      const deleted = Promise.allSettled([deletion]);
      await waitForEntry(entered, deleted);
      const added = Promise.allSettled([
        benchmarkB.addBenchmark(identifier(a))
      ]);
      try {
        await waitForPropertyWaiters(1);
      } finally {
        release.open();
        await deleted;
        await added;
        spy.mockRestore();
      }
      expect(await deleted).toEqual([{ status: 'fulfilled', value: false }]);
      expect(await added).toEqual([{ status: 'fulfilled', value: null }]);
      expect(await readIds()).toEqual([]);
      expect(
        await prismaA.symbolProfile.findUnique({ where: { id: a.id } })
      ).toBeNull();
      expect(await prismaA.marketData.count({ where: identifier(a) })).toBe(0);
    }, 30000);

    it('rechecks the benchmark property inside the merge transaction after a stale preflight', async () => {
      const a = await createProfile('A');
      const b = await createProfile('B');
      const isBenchmark = jest.fn(async () => {
        await benchmarkB.addBenchmark(identifier(a));
        return false;
      });
      const admin = new AssetProfilesService(
        {} as never,
        {} as never,
        { isBenchmark } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        marketA,
        prismaA,
        propertiesA,
        new SymbolProfileService(prismaA)
      );
      const gather = jest
        .spyOn(admin, 'gatherSymbolAndEmitPortfolioChangedEvents')
        .mockResolvedValue(undefined);
      await expect(
        admin.mergeAssetProfile(identifier(a), identifier(b))
      ).rejects.toMatchObject({ status: 409 });
      expect(await readIds()).toEqual([a.id]);
      expect(
        await prismaA.symbolProfile.count({
          where: { id: { in: [a.id, b.id] } }
        })
      ).toBe(2);
      expect(await prismaA.marketData.count({ where: identifier(a) })).toBe(1);
      expect(gather).not.toHaveBeenCalled();
    }, 30000);

    it('validates full benchmark replacements and rolls back both property data and global revision', async () => {
      const a = await createProfile('A');
      await putBenchmarks([a.id]);
      const before = await revision();
      await expect(putBenchmarks([randomUUID()])).rejects.toMatchObject({
        status: 409
      });
      await expect(
        propertiesA.put({ key: PROPERTY_BENCHMARKS, value: '{}' })
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        propertiesA.withSharedPropertyTransaction(async (tx) => {
          await putSharedProperty(tx, {
            key: PROPERTY_BENCHMARKS,
            value: '[]'
          });
          throw new Error('forced property rollback');
        })
      ).rejects.toThrow('forced property rollback');
      expect(await readIds()).toEqual([a.id]);
      expect(await revision()).toBe(before);
      await propertiesB.delete({ key: PROPERTY_BENCHMARKS });
      expect(
        await prismaA.property.findUnique({
          where: { key: PROPERTY_BENCHMARKS }
        })
      ).toBeNull();
      expect(await revision()).not.toBe(before);
    }, 30000);

    it('preserves a concurrent currency replacement and reads the committed list across instances', async () => {
      const { asset, code } = await createCurrencyFixture();
      const other = code === 'QZZ' ? 'QZY' : 'QZZ';
      const old = await marketA.captureSplitWriteFence([asset]);
      expect(await currencyList()).toEqual([code]);
      const before = await revision();
      const entered = latch(),
        release = latch();
      const holder = propertiesA.withSharedPropertyTransaction(async (tx) => {
        entered.open();
        await release.promise;
        await putSharedProperty(tx, {
          key: PROPERTY_CURRENCIES,
          value: JSON.stringify([code, other])
        });
      });
      await waitForEntry(entered, holder);
      const removed = Promise.allSettled([
        marketB.deleteCoordinatedProfileData({
          identifier: asset,
          allowCustomCurrencyRemoval: true
        })
      ]);
      try {
        await waitForPropertyWaiters(1);
      } finally {
        release.open();
        await holder;
        await removed;
      }
      expect(await removed).toEqual([{ status: 'fulfilled', value: true }]);
      expect(await currencyList()).toEqual([other]);
      expect(await propertiesA.getByKey<string[]>(PROPERTY_CURRENCIES)).toEqual(
        [other]
      );
      expect(await prismaA.marketData.count({ where: asset })).toBe(0);
      expect((await marketB.captureSplitWriteFence([asset]))[0]).toMatchObject({
        profileId: null,
        generation: null,
        seriesGeneration: expect.any(String)
      });
      await expect(
        marketA.updateMany({
          data: [{ ...asset, date, marketPrice: 1.1, state: 'CLOSE' }],
          writeFence: old
        })
      ).rejects.toMatchObject({ status: 409 });
      expect(await revision()).not.toBe(before);
    }, 30000);

    it('rejects a profile-free FX writer blocked behind a committing currency deletion', async () => {
      const { asset } = await createCurrencyFixture();
      const old = await marketB.captureSplitWriteFence([asset]);
      const entered = latch(),
        release = latch();
      const rotate = marketA.rotateMarketSeriesBasis.bind(marketA);
      const spy = jest
        .spyOn(marketA, 'rotateMarketSeriesBasis')
        .mockImplementationOnce(async (...args) => {
          await rotate(...args);
          entered.open();
          await release.promise;
        });
      const deletion = marketA.deleteCoordinatedProfileData({
        identifier: asset,
        allowCustomCurrencyRemoval: true
      });
      // Attach rejection handlers before opening the competing connection.
      const deleted = Promise.allSettled([deletion]);
      let written: Promise<PromiseSettledResult<unknown>[]> | undefined;
      try {
        await waitForEntry(entered, deleted);
        expect(await marketB.captureSplitWriteFence([asset])).toEqual(old);
        expect(await prismaB.marketData.count({ where: asset })).toBe(1);
        written = Promise.allSettled([
          marketB.updateMany({
            data: [{ ...asset, date, marketPrice: 1.4, state: 'CLOSE' }],
            writeFence: old
          })
        ]);
        await waitForMarketWaiter(asset);
      } finally {
        release.open();
        await deleted;
        if (written) await written;
        spy.mockRestore();
      }
      expect(await deleted).toEqual([{ status: 'fulfilled', value: true }]);
      expect(await written).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ status: 409 }) }
      ]);
      expect(await prismaB.marketData.count({ where: asset })).toBe(0);
      expect(await currencyList()).toEqual([]);
      expect((await marketB.captureSplitWriteFence([asset]))[0]).toMatchObject({
        profileId: null,
        generation: null,
        seriesGeneration: expect.any(String)
      });
    }, 30000);

    it('isolates late FX quote publications in Redis and preserves the fresh series on another instance', async () => {
      const { asset, code } = await createCurrencyFixture();
      const entered = latch(),
        release = latch();
      const quote = (marketPrice: number) => ({
        [asset.symbol]: {
          currency: code,
          dataSource: asset.dataSource,
          marketPrice,
          marketState: 'open'
        }
      });
      const getQuotesA = jest.fn(async () => {
        entered.open();
        await release.promise;
        return quote(1.3);
      });
      const getQuotesB = jest.fn(async () => quote(1.7));
      const provider = (getQuotes: jest.Mock) =>
        ({
          canHandle: jest.fn((symbol: string) => symbol === asset.symbol),
          getName: () => asset.dataSource,
          getDataProviderInfo: () => ({ isPremium: false }),
          getQuotes
        }) as never;
      const quoteConfig = {
        get: (name: string) => (name === 'CACHE_QUOTES_TTL' ? 60000 : undefined)
      } as never;
      const serviceA = new DataProviderService(
        quoteConfig,
        [provider(getQuotesA)],
        marketA,
        prismaA,
        propertiesA,
        cacheA
      );
      const serviceB = new DataProviderService(
        quoteConfig,
        [provider(getQuotesB)],
        marketB,
        prismaB,
        propertiesB,
        cacheB
      );
      const writes: Promise<unknown>[] = [];
      const track = (cache: RedisCacheService) => {
        const set = cache.set.bind(cache);
        return jest
          .spyOn(cache, 'set')
          .mockImplementation((key, value, ttl) => {
            if (key.startsWith(cache.getQuoteKey(asset))) cacheKeys.add(key);
            const result = set(key, value, ttl);
            writes.push(result);
            // Observe async publications even when the data provider does not await them.
            void result.catch(() => undefined);
            return result;
          });
      };
      const setA = track(cacheA),
        setB = track(cacheB);
      const request = { items: [asset] };
      const old = Promise.allSettled([serviceA.getQuotes(request)]);
      const id = getAssetProfileIdentifier(asset);
      try {
        await waitForEntry(entered, old);
        await marketB.deleteCoordinatedProfileData({
          identifier: asset,
          allowCustomCurrencyRemoval: true
        });
        // A new explicit configuration may legitimately reacquire the series.
        await propertiesB.put({
          key: PROPERTY_CURRENCIES,
          value: JSON.stringify([code])
        });
        expect((await serviceB.getQuotes(request))[id].marketPrice).toBe(1.7);
        expect(getQuotesB).toHaveBeenCalledWith(
          expect.objectContaining({ useCache: false })
        );
      } finally {
        release.open();
        await old;
        await Promise.all(writes);
      }
      expect(await old).toEqual([
        {
          status: 'fulfilled',
          value: expect.objectContaining({
            [id]: expect.objectContaining({ marketPrice: 1.3 })
          })
        }
      ]);
      const oldKey = setA.mock.calls.find(([key]) =>
        key.startsWith(cacheA.getQuoteKey(asset))
      )?.[0];
      const newKey = setB.mock.calls.find(([key]) =>
        key.startsWith(cacheB.getQuoteKey(asset))
      )?.[0];
      expect(oldKey).toBeDefined();
      expect(newKey).toBeDefined();
      expect(newKey).not.toBe(oldKey);
      expect(JSON.parse(await cacheB.get(oldKey)).marketPrice).toBe(1.3);
      expect(JSON.parse(await cacheA.get(newKey)).marketPrice).toBe(1.7);
      expect((await serviceA.getQuotes(request))[id].marketPrice).toBe(1.7);
      expect(getQuotesA).toHaveBeenCalledTimes(1);
      const stored = await prismaB.marketData.findMany({ where: asset });
      expect(stored).toEqual([
        expect.objectContaining({
          date: getStartOfUtcDate(new Date()),
          marketPrice: 1.7,
          state: 'INTRADAY'
        })
      ]);
    }, 30000);

    it('rejects late derived FX writes and isolates their cache when only the root generation changes', async () => {
      const root = { dataSource: DataSource.MANUAL, symbol: 'USDGBP' };
      const derived = { ...root, symbol: 'USDGBp' };
      const identifiers = [root, derived];
      for (const asset of identifiers) {
        expect(await prismaA.marketData.count({ where: asset })).toBe(0);
        expect(await prismaA.symbolProfile.count({ where: asset })).toBe(0);
        expect(
          await prismaA.portfolioMarketSeriesGeneration.count({ where: asset })
        ).toBe(0);
        const [scope] = await prismaA.$queryRaw<
          { count: number }[]
        >`SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision" WHERE scope = portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol})`;
        expect(scope.count).toBe(0);
      }
      const quote = (marketPrice: number) => ({
        USDGBP: {
          currency: 'GBP',
          dataSource: root.dataSource,
          marketPrice,
          marketState: 'open'
        }
      });
      const entered = latch(),
        release = latch();
      const getQuotesA = jest.fn(async () => {
        entered.open();
        await release.promise;
        return quote(0.7);
      });
      const getQuotesB = jest.fn(async () => quote(0.8));
      const provider = (getQuotes: jest.Mock) =>
        ({
          canHandle: jest.fn((symbol: string) => symbol === root.symbol),
          getName: () => root.dataSource,
          getDataProviderInfo: () => ({ isPremium: false }),
          getQuotes
        }) as never;
      const quoteConfig = {
        get: (name: string) => (name === 'CACHE_QUOTES_TTL' ? 60000 : undefined)
      } as never;
      const writes: Promise<unknown>[] = [];
      // Use a private Redis namespace even if another fixture used this pair.
      const namespace = `derived-audit-${randomUUID()}:`;
      const track = (cache: RedisCacheService) => {
        const key = cache.getQuoteKey.bind(cache);
        jest
          .spyOn(cache, 'getQuoteKey')
          .mockImplementation((asset) => `${namespace}${key(asset)}`);
        const set = cache.set.bind(cache);
        return jest
          .spyOn(cache, 'set')
          .mockImplementation((key, value, ttl) => {
            if (key.startsWith(namespace)) cacheKeys.add(key);
            const result = set(key, value, ttl);
            writes.push(result);
            void result.catch(() => undefined);
            return result;
          });
      };
      const setA = track(cacheA),
        setB = track(cacheB);
      const serviceA = new DataProviderService(
        quoteConfig,
        [provider(getQuotesA)],
        marketA,
        prismaA,
        propertiesA,
        cacheA
      );
      const serviceB = new DataProviderService(
        quoteConfig,
        [provider(getQuotesB)],
        marketB,
        prismaB,
        propertiesB,
        cacheB
      );
      const id = getAssetProfileIdentifier(derived);
      const request = { items: identifiers };
      try {
        const before = await marketA.captureSplitWriteFence(identifiers);
        const old = Promise.allSettled([serviceA.getQuotes(request)]);
        try {
          await waitForEntry(entered, old);
          await marketB.deleteMany(root);
          expect((await marketB.captureSplitWriteFence([derived]))[0]).toEqual(
            before.find((item) => item.symbol === derived.symbol)
          );
          expect((await serviceB.getQuotes(request))[id].marketPrice).toBe(80);
        } finally {
          release.open();
          await old;
          await Promise.all(writes);
        }
        expect(await old).toEqual([
          {
            status: 'fulfilled',
            value: expect.objectContaining({
              [id]: expect.objectContaining({ marketPrice: 70 })
            })
          }
        ]);
        const oldKey = setA.mock.calls.find(([key]) =>
          key.startsWith(cacheA.getQuoteKey(derived))
        )?.[0];
        const newKey = setB.mock.calls.find(([key]) =>
          key.startsWith(cacheB.getQuoteKey(derived))
        )?.[0];
        expect(oldKey).toBeDefined();
        expect(newKey).toBeDefined();
        expect(oldKey).not.toBe(newKey);
        expect(JSON.parse(await cacheB.get(oldKey)).marketPrice).toBe(70);
        expect(JSON.parse(await cacheA.get(newKey)).marketPrice).toBe(80);
        expect((await serviceA.getQuotes(request))[id].marketPrice).toBe(80);
        expect(getQuotesA).toHaveBeenCalledTimes(1);
        const stale = {
          ...derived,
          date,
          marketPrice: 60,
          state: 'CLOSE' as const
        };
        await expect(
          marketA.updateMany({
            data: [stale],
            writeFence: before,
            includeDerivedDependencies: true
          })
        ).rejects.toMatchObject({ status: 409 });
        await expect(
          marketA.replaceForSymbol({
            ...derived,
            data: [stale],
            writeFence: before,
            includeDerivedDependencies: true
          })
        ).rejects.toMatchObject({ status: 409 });
        expect(await prismaB.marketData.findMany({ where: derived })).toEqual([
          expect.objectContaining({ marketPrice: 80, state: 'INTRADAY' })
        ]);
      } finally {
        await prismaA.marketData.deleteMany({ where: { OR: identifiers } });
        await prismaA.portfolioMarketSeriesGeneration.deleteMany({
          where: { OR: identifiers }
        });
        for (const asset of identifiers)
          await prismaA.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE scope = portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol})`;
      }
    }, 30000);

    it('preserves committed benchmark and currency mutations when post-commit derived operations fail', async () => {
      const a = await createProfile('A');
      const remove = jest
        .spyOn(cacheA, 'remove')
        .mockRejectedValueOnce(new Error('synthetic Redis failure'));
      await expect(
        benchmarkA.addBenchmark(identifier(a))
      ).resolves.toMatchObject({ id: a.id });
      expect(await readIds()).toEqual([a.id]);
      expect(remove).toHaveBeenCalledWith('BENCHMARKS:v2');
      remove.mockRestore();
      const initialize = jest
        .fn()
        .mockRejectedValue(new Error('synthetic FX refresh failure'));
      const admin = new AdminService(
        {} as never,
        { initialize } as never,
        prismaA,
        propertiesA,
        {} as UserService
      );
      await expect(
        admin.putSetting(PROPERTY_CURRENCIES, '["QZZ"]')
      ).resolves.toMatchObject({ key: PROPERTY_CURRENCIES });
      expect(await currencyList()).toEqual(['QZZ']);
      expect(initialize).toHaveBeenCalledTimes(1);
    }, 30000);

    it('isolates late benchmark publications and retains a warm cache across independent Redis clients', async () => {
      const a = await createProfile('A');
      const b = await createProfile('B');
      await propertiesA.put({
        key: PROPERTY_BENCHMARKS,
        value: JSON.stringify([{ symbolProfileId: a.id, enableSharing: true }])
      });
      const entered = latch(),
        release = latch();
      const track = (cache: RedisCacheService) => {
        const set = cache.set.bind(cache);
        return jest
          .spyOn(cache, 'set')
          .mockImplementation(async (key, value, ttl) => {
            if (key.startsWith('BENCHMARKS:coordinated:')) cacheKeys.add(key);
            return set(key, value, ttl);
          });
      };
      const setA = track(cacheA),
        setB = track(cacheB);
      quotesA.mockImplementationOnce(async (input) => {
        entered.open();
        await release.promise;
        return makeQuotes(input);
      });
      const old = Promise.allSettled([benchmarkA.getBenchmarks()]);
      await waitForEntry(entered, old);
      let latest: Awaited<ReturnType<BenchmarkService['getBenchmarks']>>;
      try {
        await benchmarkB.addBenchmark(identifier(b));
        latest = await benchmarkB.getBenchmarks();
        expect(latest.map(({ symbol }) => symbol).sort()).toEqual(
          [a.symbol, b.symbol].sort()
        );
      } finally {
        release.open();
        await old;
      }
      expect(await old).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ status: 503 }) }
      ]);
      const oldKey = setA.mock.calls.find(([key]) =>
        key.startsWith('BENCHMARKS:coordinated:')
      )?.[0];
      const newKey = setB.mock.calls.find(([key]) =>
        key.startsWith('BENCHMARKS:coordinated:')
      )?.[0];
      expect(oldKey).toMatch(/^BENCHMARKS:coordinated:v2:[a-f0-9]{64}$/);
      expect(newKey).toMatch(/^BENCHMARKS:coordinated:v2:[a-f0-9]{64}$/);
      expect(newKey).not.toBe(oldKey);
      expect(await cacheB.get(oldKey)).toBeDefined();
      expect(await cacheA.get(newKey)).toBeDefined();
      expect(
        (await benchmarkA.getBenchmarks()).map(({ symbol }) => symbol).sort()
      ).toEqual([a.symbol, b.symbol].sort());
      expect(quotesA).toHaveBeenCalledTimes(1);
      expect(
        (await benchmarkA.getBenchmarks({ enableSharing: true })).map(
          ({ symbol }) => symbol
        )
      ).toEqual([a.symbol]);
      expect(quotesA).toHaveBeenCalledTimes(2);
      expect([...cacheKeys]).toHaveLength(3);
      expect(
        setA.mock.calls
          .filter(([key]) => key.startsWith('BENCHMARKS:coordinated:'))
          .every(([, , ttl]) => ttl === 7200000)
      ).toBe(true);
    }, 30000);

    const createOwnedFixture = async () => {
      const userId = randomUUID();
      userIds.push(userId);
      await prismaA.user.create({ data: { id: userId } });
      const symbol = randomUUID();
      privateSymbols.push(symbol);
      const asset = { dataSource: DataSource.MANUAL, symbol };
      const profile = await prismaA.symbolProfile.create({
        data: { ...asset, currency: 'EUR', userId }
      });
      profileIds.push(profile.id);
      const price = await prismaA.marketData.create({
        data: { ...asset, date, marketPrice: 100 }
      });
      const account = await prismaA.account.create({
        data: { userId, currency: 'EUR' }
      });
      const counterparty = await prismaA.account.create({
        data: { userId, currency: 'EUR' }
      });
      const order = await prismaA.order.create({
        data: {
          userId,
          accountId: account.id,
          accountUserId: userId,
          symbolProfileId: profile.id,
          date,
          currency: 'EUR',
          type: 'BUY',
          quantity: 1,
          unitPrice: 100,
          fee: 0
        }
      });
      await prismaA.accountCashState.create({
        data: {
          userId,
          accountId: account.id,
          currency: 'EUR',
          openingBalance: '200',
          openingDate: date,
          lastSequence: 2
        }
      });
      await prismaA.cashEvent.create({
        data: {
          userId,
          accountId: account.id,
          orderId: order.id,
          date,
          sequence: 1,
          value: '-100',
          type: 'MOVEMENT'
        }
      });
      await prismaA.cashEvent.create({
        data: {
          userId,
          accountId: account.id,
          date,
          sequence: 2,
          value: '-20',
          type: 'MOVEMENT',
          transferId: randomUUID(),
          transferCounterpartyAccountId: counterparty.id
        }
      });
      await prismaA.accountBalance.create({
        data: {
          userId,
          accountId: account.id,
          date,
          value: 80,
          isCashManagementProjection: true
        }
      });
      return { userId, asset, profile, price, account, order };
    };

    const makeUserService = (prisma: PrismaService = prismaA) => {
      const emitter = new EventEmitter2();
      const notified = jest.fn(async () => {
        throw new Error('synthetic post-commit notification failure');
      });
      emitter.on(PortfolioChangedEvent.getName(), notified);
      return {
        subject: new UserService(
          null,
          config,
          emitter,
          null,
          prisma,
          propertiesA,
          null,
          null,
          null
        ),
        notified
      };
    };
    const ownerCounts = async (userId: string) =>
      Promise.all([
        prismaB.user.count({ where: { id: userId } }),
        prismaB.account.count({ where: { userId } }),
        prismaB.order.count({ where: { userId } }),
        prismaB.accountCashState.count({ where: { userId } }),
        prismaB.cashEvent.count({ where: { userId } }),
        prismaB.accountBalance.count({ where: { userId } }),
        prismaB.symbolProfile.count({ where: { userId } })
      ]);

    it('atomically deletes a private portfolio and fences late prices without deleting public or other owner data', async () => {
      const a = await createOwnedFixture();
      const b = await createOwnedFixture();
      const publicProfile = await createProfile('Public shared asset');
      await prismaA.order.create({
        data: {
          userId: a.userId,
          symbolProfileId: publicProfile.id,
          date,
          type: 'BUY',
          quantity: 1,
          unitPrice: 100,
          fee: 0
        }
      });
      await putBenchmarks([a.profile.id, publicProfile.id]);
      const old = await marketB.captureSplitWriteFence([a.asset]);
      const otherBefore = await ownerCounts(b.userId);
      const otherBasis = await marketB.captureSplitWriteFence([
        b.asset,
        identifier(publicProfile)
      ]);
      const { subject, notified } = makeUserService();
      await expect(subject.deleteUser({ id: a.userId })).resolves.toMatchObject(
        { id: a.userId }
      );
      expect(notified).toHaveBeenCalledTimes(1);
      expect(await ownerCounts(a.userId)).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect(await ownerCounts(b.userId)).toEqual(otherBefore);
      expect(
        await marketB.captureSplitWriteFence([
          b.asset,
          identifier(publicProfile)
        ])
      ).toEqual(expect.arrayContaining(otherBasis));
      expect(await prismaB.marketData.count({ where: a.asset })).toBe(0);
      expect(
        await prismaB.marketData.findUnique({ where: { id: b.price.id } })
      ).toEqual(b.price);
      expect(
        await prismaB.symbolProfile.count({ where: { id: publicProfile.id } })
      ).toBe(1);
      expect(
        await prismaB.marketData.count({ where: identifier(publicProfile) })
      ).toBe(1);
      expect(await readIds()).toEqual([publicProfile.id]);
      expect(
        (await marketB.captureSplitWriteFence([a.asset]))[0]
      ).toMatchObject({
        profileId: null,
        seriesGeneration: expect.any(String)
      });
      await expect(
        marketB.updateMany({
          data: [{ ...a.asset, date, marketPrice: 110, state: 'CLOSE' }],
          writeFence: old
        })
      ).rejects.toMatchObject({ status: 409 });
      expect(await prismaB.marketData.count({ where: a.asset })).toBe(0);
    }, 30000);

    it('rejects owner deletion when foreign financial data reference owned assets accounts orders or tags', async () => {
      const a = await createOwnedFixture();
      const b = await createOwnedFixture();
      const { subject, notified } = makeUserService();
      const foreign = await prismaB.order.create({
        data: {
          userId: b.userId,
          symbolProfileId: a.profile.id,
          date,
          type: 'BUY',
          quantity: 1,
          unitPrice: 100,
          fee: 0
        }
      });
      const before = await ownerCounts(a.userId);
      const other = await ownerCounts(b.userId);
      const basis = await marketB.captureSplitWriteFence([a.asset]);
      await expect(subject.deleteUser({ id: a.userId })).rejects.toMatchObject({
        status: 409
      });
      expect(await ownerCounts(a.userId)).toEqual(before);
      expect(await ownerCounts(b.userId)).toEqual(other);
      expect(await marketB.captureSplitWriteFence([a.asset])).toEqual(basis);
      await prismaB.order.update({
        where: { id: foreign.id },
        data: {
          symbolProfileId: b.profile.id,
          accountId: a.account.id,
          accountUserId: a.userId
        }
      });
      await expect(subject.deleteUser({ id: a.userId })).rejects.toMatchObject({
        status: 409
      });
      expect(await ownerCounts(a.userId)).toEqual(before);
      expect(await ownerCounts(b.userId)).toEqual(other);
      await prismaB.order.update({
        where: { id: foreign.id },
        data: { accountId: null, accountUserId: null }
      });
      const tag = await prismaA.tag.create({
        data: { userId: a.userId, name: 'Private fixture tag' }
      });
      await prismaB.order.update({
        where: { id: foreign.id },
        data: { tags: { connect: { id: tag.id } } }
      });
      await expect(subject.deleteUser({ id: a.userId })).rejects.toMatchObject({
        status: 409
      });
      await prismaB.order.update({
        where: { id: foreign.id },
        data: { tags: { disconnect: { id: tag.id } } }
      });
      await prismaB.tagsOnAccounts.create({
        data: { userId: b.userId, accountId: b.account.id, tagId: tag.id }
      });
      await expect(subject.deleteUser({ id: a.userId })).rejects.toMatchObject({
        status: 409
      });
      await prismaB.tagsOnAccounts.deleteMany({ where: { tagId: tag.id } });
      const unlinked = await prismaA.order.create({
        data: {
          userId: a.userId,
          symbolProfileId: a.profile.id,
          date,
          type: 'BUY',
          quantity: 1,
          unitPrice: 100,
          fee: 0
        }
      });
      await prismaB.cashEvent.create({
        data: {
          userId: b.userId,
          accountId: b.account.id,
          orderId: unlinked.id,
          date,
          sequence: 3,
          value: '-100',
          type: 'MOVEMENT'
        }
      });
      await expect(subject.deleteUser({ id: a.userId })).rejects.toMatchObject({
        status: 409
      });
      expect(await prismaB.order.count({ where: { id: unlinked.id } })).toBe(1);
      expect(
        await prismaB.cashEvent.count({
          where: { userId: b.userId, orderId: unlinked.id }
        })
      ).toBe(1);
      expect(notified).not.toHaveBeenCalled();
    }, 30000);

    it('rolls back owner deletion, private prices, benchmarks and generations after a late transactional failure', async () => {
      const a = await createOwnedFixture();
      await putBenchmarks([a.profile.id]);
      const before = await ownerCounts(a.userId);
      const basis = await marketB.captureSplitWriteFence([a.asset]);
      const global = await revision();
      const markers = () =>
        prismaB.portfolioSnapshotRevision.findMany({
          where: {
            scope: { in: [`user:${a.userId}`, `asset:${a.profile.id}`] }
          },
          orderBy: [{ scope: 'asc' }, { transactionId: 'asc' }]
        });
      const originalMarkers = await markers();
      // Execute the real production callback completely, then fail before commit.
      // This leaves the production delegate and all PostgreSQL triggers intact.
      const wrapper = {
        $transaction: (
          operation: (tx: Prisma.TransactionClient) => Promise<unknown>
        ) =>
          prismaA.$transaction(
            async (tx) => {
              await operation(tx);
              expect(await tx.user.count({ where: { id: a.userId } })).toBe(0);
              expect(await tx.marketData.count({ where: a.asset })).toBe(0);
              expect(
                await tx.portfolioMarketSeriesGeneration.count({
                  where: a.asset
                })
              ).toBe(1);
              throw new Error('synthetic failure before commit');
            },
            { timeout: 30000 }
          )
      } as unknown as PrismaService;
      const { subject, notified } = makeUserService(wrapper);
      await expect(subject.deleteUser({ id: a.userId })).rejects.toThrow(
        'synthetic failure before commit'
      );
      expect(await ownerCounts(a.userId)).toEqual(before);
      expect(
        await prismaB.marketData.findUnique({ where: { id: a.price.id } })
      ).toEqual(a.price);
      expect(await marketB.captureSplitWriteFence([a.asset])).toEqual(basis);
      expect(await readIds()).toEqual([a.profile.id]);
      expect(await revision()).toBe(global);
      expect(await markers()).toEqual(originalMarkers);
      expect(notified).not.toHaveBeenCalled();
    }, 30000);

    it('rejects user deletion if a new private profile commits while waiting for the original market lock', async () => {
      const a = await createOwnedFixture();
      const entered = latch(),
        release = latch();
      const holder = prismaB.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT portfolio_snapshot_lock_market_basis(${JSON.stringify([a.asset])}::jsonb) AS locked`;
          entered.open();
          await release.promise;
        },
        { timeout: 30000 }
      );
      await waitForEntry(entered, holder);
      const { subject, notified } = makeUserService();
      const deletion = Promise.allSettled([
        subject.deleteUser({ id: a.userId })
      ]);
      let additionalId: string;
      try {
        await waitForMarketWaiter(a.asset);
        const symbol = randomUUID();
        privateSymbols.push(symbol);
        const extra = await prismaB.symbolProfile.create({
          data: {
            dataSource: DataSource.MANUAL,
            symbol,
            currency: 'EUR',
            userId: a.userId
          }
        });
        additionalId = extra.id;
        profileIds.push(extra.id);
      } finally {
        release.open();
        await holder;
        await deletion;
      }
      expect(await deletion).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ status: 409 }) }
      ]);
      expect(
        await prismaB.symbolProfile.count({
          where: { id: { in: [a.profile.id, additionalId] } }
        })
      ).toBe(2);
      expect(await prismaB.marketData.count({ where: a.asset })).toBe(1);
      expect(
        await prismaB.portfolioMarketSeriesGeneration.count({ where: a.asset })
      ).toBe(0);
      expect(notified).not.toHaveBeenCalled();
    }, 30000);

    it('removes pending split metadata and rotates an empty private series during owner deletion', async () => {
      const a = await createOwnedFixture();
      const symbol = randomUUID();
      privateSymbols.push(symbol);
      const empty = { dataSource: DataSource.MANUAL, symbol };
      const profile = await prismaA.symbolProfile.create({
        data: { ...empty, userId: a.userId, currency: 'EUR' }
      });
      profileIds.push(profile.id);
      await prismaA.assetProfileSplit.create({
        data: {
          symbolProfileId: a.profile.id,
          date,
          numerator: 2,
          denominator: 1
        }
      });
      expect(
        await prismaA.portfolioSplitAdjustment.findUnique({
          where: { symbolProfileId: a.profile.id }
        })
      ).toMatchObject({ pending: true });
      const old = await marketB.captureSplitWriteFence([empty]);
      const { subject } = makeUserService();
      await expect(subject.deleteUser({ id: a.userId })).resolves.toMatchObject(
        { id: a.userId }
      );
      expect(
        await prismaB.assetProfileSplit.count({
          where: { symbolProfileId: a.profile.id }
        })
      ).toBe(0);
      expect(
        await prismaB.portfolioSplitAdjustment.count({
          where: { symbolProfileId: a.profile.id }
        })
      ).toBe(0);
      expect(
        await prismaB.portfolioMarketSeriesGeneration.count({
          where: { OR: [empty, a.asset] }
        })
      ).toBe(2);
      await expect(
        marketB.updateMany({
          data: [{ ...empty, date, marketPrice: 110, state: 'CLOSE' }],
          writeFence: old
        })
      ).rejects.toMatchObject({ status: 409 });
    }, 30000);
  }
);
