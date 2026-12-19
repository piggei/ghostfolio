import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { getStartOfUtcDateOfYesterday } from '@ghostfolio/common/helper';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from '@prisma/client';
import { createHash, randomInt, randomUUID } from 'node:crypto';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';
import { RedisCacheModule } from './redis-cache.module';
import { RedisCacheService } from './redis-cache.service';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Historical FX snapshot revision with PostgreSQL and Redis',
  () => {
    let moduleA: TestingModule;
    let moduleB: TestingModule;
    let prisma: PrismaService;
    let cacheA: RedisCacheService;
    let cacheB: RedisCacheService;
    const users: string[] = [];
    const profileIds: string[] = [];
    const quoteIds: string[] = [];
    const quoteScopes: { dataSource: DataSource; symbol: string }[] = [];
    const keys = new Set<string>();
    const fixtureCurrencies = new Set<string>();
    const date = new Date('2026-10-01T00:00:00Z');

    // Private test currency codes keep the fixture's pair symbols separate
    // from ordinary FX data in the disposable database.
    const currency = () => {
      let code: string;
      do {
        code = `Q${String.fromCharCode(65 + randomInt(26))}${String.fromCharCode(65 + randomInt(26))}`;
      } while (code === 'QAR' || fixtureCurrencies.has(code));
      fixtureCurrencies.add(code);
      return code;
    };
    const key = async (
      cache: RedisCacheService,
      userId: string,
      userCurrency: string
    ) => {
      const result = await cache.getCurrentPortfolioSnapshotKey({
        calculationType: PerformanceCalculationType.MWR,
        userId,
        userCurrency
      });
      keys.add(result);
      return result;
    };
    const createUser = async () => {
      const userId = randomUUID();
      users.push(userId);
      await prisma.user.create({ data: { id: userId } });
      return userId;
    };
    const createAccount = (userId: string, nativeCurrency: string) =>
      prisma.account.create({
        data: { userId, currency: nativeCurrency, name: 'FX revision fixture' }
      });
    const createQuote = async (
      symbol: string,
      dataSource: DataSource = DataSource.YAHOO,
      quoteDate = date
    ) => {
      // Do not change or remove any pre-existing quote or revision marker.
      expect(
        await prisma.marketData.count({ where: { dataSource, symbol } })
      ).toBe(0);
      const [row] = await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
        WHERE "scope" = portfolio_snapshot_market_scope(${dataSource}::text, ${symbol})
      `;
      expect(row.count).toBe(0);
      const quote = await prisma.marketData.create({
        data: { dataSource, symbol, date: quoteDate, marketPrice: 1.25 }
      });
      quoteScopes.push({ dataSource, symbol });
      quoteIds.push(quote.id);
      return quote;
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
        process.env.DATA_SOURCE_EXCHANGE_RATES !== DataSource.YAHOO
      ) {
        throw new Error(
          'Isolated MWR PostgreSQL, Redis and YAHOO FX source required'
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
      prisma = moduleA.get(PrismaService);
      cacheA = moduleA.get(RedisCacheService);
      cacheB = moduleB.get(RedisCacheService);
      const [identity] = await prisma.$queryRaw<
        { database: string; port: number }[]
      >`
        SELECT current_database() AS database, inet_server_port() AS port
      `;
      expect(identity).toEqual({ database: 'cash_test_mwr', port: 5432 });
      expect(await cacheA.isHealthy()).toBe(true);
    }, 30000);

    afterAll(async () => {
      try {
        if (prisma) {
          await prisma.cashEvent.deleteMany({
            where: { userId: { in: users } }
          });
          await prisma.order.deleteMany({ where: { userId: { in: users } } });
          await prisma.user.deleteMany({ where: { id: { in: users } } });
          await prisma.symbolProfile.deleteMany({
            where: { id: { in: profileIds } }
          });
          await prisma.marketData.deleteMany({
            where: { id: { in: quoteIds } }
          });
          for (const scope of [
            ...users.map((id) => `user:${id}`),
            ...profileIds.map((id) => `asset:${id}`)
          ]) {
            await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${scope}`;
          }
          for (const { dataSource, symbol } of quoteScopes) {
            await prisma.$executeRaw`
              DELETE FROM "PortfolioSnapshotRevision"
              WHERE "scope" = portfolio_snapshot_market_scope(${dataSource}::text, ${symbol})
            `;
          }
        }
        if (cacheA) {
          for (const snapshotKey of keys) await cacheA.remove(snapshotKey);
          for (const userId of users) {
            await cacheA.remove(
              `portfolio-valuation-epoch-v3-${createHash('sha256').update(userId).digest('hex')}`
            );
          }
        }
      } finally {
        await moduleB?.close();
        await moduleA?.close();
      }
    }, 30000);

    it('refreshes current FX from PostgreSQL across service instances without reusing an old process map', async () => {
      const native = currency();
      const unrelated = currency();
      const userId = await createUser();
      await createAccount(userId, native);
      const yesterday = getStartOfUtcDateOfYesterday();
      const rate = await createQuote(
        `USD${native}`,
        DataSource.YAHOO,
        yesterday
      );
      const unrelatedRate = await createQuote(
        `USD${unrelated}`,
        DataSource.YAHOO,
        yesterday
      );
      const scope = { userId, userCurrency: 'USD', ttlMs: 60000 };
      const makeService = () => {
        const provider = new DataProviderService(
          { get: () => DataSource.YAHOO } as never,
          [],
          {} as never,
          prisma,
          {} as never,
          {} as never
        );
        // Use the real strict historical DB reader, and no external network.
        const quotes = jest.spyOn(provider, 'getQuotes').mockResolvedValue({});
        const service = new ExchangeRateDataService(
          provider,
          {} as never,
          prisma,
          {} as never
        );
        const convert = () =>
          service.withSynchronizedSnapshotRates(scope, async () =>
            service.toCurrency(100, native, 'USD')
          );
        return { service, convert, quotes };
      };
      const first = makeService();
      const second = makeService();
      await expect(first.convert()).resolves.toBe(80);
      await expect(second.convert()).resolves.toBe(80);
      await prisma.marketData.update({
        where: { id: unrelatedRate.id },
        data: { marketPrice: 3 }
      });
      await expect(first.convert()).resolves.toBe(80);
      expect(first.quotes).toHaveBeenCalledTimes(1);
      const before = await key(cacheA, userId, 'USD');
      await prisma.marketData.update({
        where: { id: rate.id },
        data: { marketPrice: 2 }
      });
      expect(await key(cacheB, userId, 'USD')).not.toBe(before);
      await expect(first.convert()).resolves.toBe(50);
      await expect(second.convert()).resolves.toBe(50);
      expect(first.quotes).toHaveBeenCalledTimes(2);
      expect(second.quotes).toHaveBeenCalledTimes(2);
      await prisma.marketData.delete({ where: { id: rate.id } });
      await expect(first.convert()).rejects.toThrow(
        'Snapshot FX rate unavailable'
      );
    });

    it('isolates different current FX captures at the same durable revision across real Redis clients', async () => {
      const native = currency();
      const userId = await createUser();
      await createAccount(userId, native);
      const scope = { userId, userCurrency: 'USD', ttlMs: 60000 };
      const symbol = `USD${native}`;
      const makeService = (marketPrice: number) =>
        new ExchangeRateDataService(
          {
            getDataSourceForExchangeRates: () => DataSource.YAHOO,
            getHistorical: jest.fn().mockResolvedValue({}),
            getQuotes: jest
              .fn()
              .mockResolvedValue({ [`YAHOO-${symbol}`]: { marketPrice } })
          } as never,
          {} as never,
          prisma,
          {} as never
        );
      const firstFx = makeService(1.25);
      const secondFx = makeService(2);
      const first = await firstFx.withPortfolioResponseRates(scope, async () =>
        firstFx.getPortfolioResponseFxCapture()
      );
      const second = await secondFx.withPortfolioResponseRates(
        scope,
        async () => secondFx.getPortfolioResponseFxCapture()
      );
      expect(first.dependencyKey).toBe(second.dependencyKey);
      expect(first.id).not.toBe(second.id);
      const getKey = async (cache: RedisCacheService, fxContextId: string) => {
        const result = await cache.getCurrentPortfolioSnapshotKey({
          calculationType: PerformanceCalculationType.MWR,
          userId,
          userCurrency: 'USD',
          fxContextId
        });
        keys.add(result);
        return result;
      };
      const legacy = await key(cacheA, userId, 'USD');
      const firstKey = await getKey(cacheA, first.id);
      const secondKey = await getKey(cacheA, second.id);
      expect(new Set([legacy, firstKey, secondKey]).size).toBe(3);
      await cacheA.set(firstKey, 'first capture', 60000);
      await cacheB.set(secondKey, 'second capture', 60000);
      expect(await getKey(cacheB, first.id)).toBe(firstKey);
      expect(await getKey(cacheB, second.id)).toBe(secondKey);
      expect(await cacheB.get(firstKey)).toBe('first capture');
      expect(await cacheA.get(secondKey)).toBe('second capture');
      expect(await cacheB.get(legacy)).toBeUndefined();
      await createQuote(symbol);
      const current = await getKey(cacheB, first.id);
      expect(current).not.toBe(firstKey);
      expect(await cacheB.get(current)).toBeUndefined();
      expect(await cacheB.get(firstKey)).toBe('first capture');
      const operation = jest.fn().mockResolvedValue(1);
      await expect(
        secondFx.withCapturedPortfolioResponseRates(scope, first, operation)
      ).resolves.toBeUndefined();
      expect(operation).not.toHaveBeenCalled();
    });

    it('isolates FX providers, bases and portfolios while tracking historical direct, inverse, USD and derived pairs', async () => {
      const base = currency();
      const alternateBase = currency();
      const native = currency();
      const unrelated = currency();
      const orderCurrency = currency();
      const managedCurrency = currency();
      const historicCounterpartyCurrency = currency();
      const userId = await createUser();
      const otherId = await createUser();
      const sameCurrencyId = await createUser();
      const legacy = await createAccount(userId, native);
      const managed = await createAccount(userId, managedCurrency);
      await createAccount(otherId, unrelated);
      await createAccount(sameCurrencyId, base);
      const profile = await prisma.symbolProfile.create({
        data: {
          userId,
          currency: 'GBp',
          dataSource: DataSource.MANUAL,
          symbol: `REV-FX-${randomUUID()}`
        }
      });
      profileIds.push(profile.id);
      await prisma.order.create({
        data: {
          userId,
          symbolProfileId: profile.id,
          currency: orderCurrency,
          date,
          fee: 0,
          quantity: 1,
          unitPrice: 10,
          type: 'BUY'
        }
      });
      await prisma.accountCashState.create({
        data: {
          accountId: managed.id,
          userId,
          currency: managedCurrency,
          openingDate: date,
          openingBalance: '100',
          lastSequence: 1
        }
      });
      await prisma.cashEvent.create({
        data: {
          accountId: managed.id,
          userId,
          date,
          sequence: 1,
          type: 'MOVEMENT',
          value: '-5',
          transferId: randomUUID(),
          transferCounterpartyAccountId: legacy.id,
          transferCounterpartyMode: 'LEGACY',
          transferCounterpartyAmount: '5',
          transferCounterpartyCurrency: historicCounterpartyCurrency
        }
      });
      const initial = await key(cacheA, userId, base);
      let previous = initial;
      let other = await key(cacheA, otherId, base);
      const same = await key(cacheA, sameCurrencyId, base);
      const alternate = await key(cacheA, userId, alternateBase);
      await cacheA.set(initial, 'old FX snapshot', 60000);
      const changed = async () => {
        const current = await key(cacheB, userId, base);
        expect(current).not.toBe(previous);
        expect(await key(cacheA, userId, base)).toBe(current);
        expect(await cacheB.get(current)).toBeUndefined();
        previous = current;
      };
      const checkUnrelated = async () => {
        expect(await key(cacheB, otherId, base)).toBe(other);
        expect(await key(cacheB, sameCurrencyId, base)).toBe(same);
      };

      const directPair = `${native}${base}`;
      const manualRevision = new PortfolioSnapshotRevisionService(prisma, {
        get: () => DataSource.MANUAL
      } as never);
      const manualBefore = await manualRevision.getRevision(userId, base);
      await createQuote(directPair, DataSource.MANUAL);
      expect(await manualRevision.getRevision(userId, base)).not.toBe(
        manualBefore
      );
      expect(await key(cacheB, userId, base)).toBe(initial);
      await checkUnrelated();

      const direct = await createQuote(directPair);
      await changed();
      expect(await cacheB.get(initial)).toBe('old FX snapshot');
      // The requested base is not a persisted currency of the first user.
      // A different requested base must not acquire this direct pair.
      expect(await key(cacheB, userId, alternateBase)).toBe(alternate);
      await checkUnrelated();

      for (const symbol of [
        `${base}${native}`,
        `USD${native}`,
        `GBP${base}`,
        `${base}GBP`,
        `${orderCurrency}GBp`,
        `${managedCurrency}${base}`,
        `${historicCounterpartyCurrency}${base}`
      ]) {
        await createQuote(symbol);
        await changed();
        await checkUnrelated();
      }

      // Neither portfolio contains both of these currencies.
      await createQuote(`${native}${unrelated}`);
      expect(await key(cacheB, userId, base)).toBe(previous);
      await checkUnrelated();

      // The USD/base leg can affect both multi-currency portfolios, but not
      // a user who has only the requested base currency.
      await createQuote(`USD${base}`);
      await changed();
      const otherAfter = await key(cacheB, otherId, base);
      expect(otherAfter).not.toBe(other);
      other = otherAfter;
      expect(await key(cacheB, sameCurrencyId, base)).toBe(same);

      await expect(
        prisma.$transaction(
          async (tx) => {
            await tx.marketData.update({
              where: { id: direct.id },
              data: { marketPrice: 2 }
            });
            expect(await key(cacheB, userId, base)).toBe(previous);
            throw new Error('intentional FX rollback');
          },
          { timeout: 15000 }
        )
      ).rejects.toThrow('intentional FX rollback');
      expect(await key(cacheB, userId, base)).toBe(previous);
      await prisma.marketData.update({
        where: { id: direct.id },
        data: { marketPrice: 3 }
      });
      await changed();
      await checkUnrelated();
      await prisma.marketData.delete({ where: { id: direct.id } });
      await changed();
      await checkUnrelated();

      // A late worker still writing the pre-mutation key cannot revive it.
      await cacheA.set(initial, 'late old FX snapshot', 60000);
      expect(await key(cacheB, userId, base)).toBe(previous);
      expect(await cacheB.get(previous)).toBeUndefined();
    }, 60000);
  }
);
