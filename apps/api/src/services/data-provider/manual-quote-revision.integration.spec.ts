import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';

import { ConfigService } from '@nestjs/config';
import { DataSource } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { DataProviderService } from './data-provider.service';
import { captureManualQuoteRevisions } from './manual-quote-revision';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';
jest.setTimeout(30000);

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

(enabled ? describe : describe.skip)(
  'MANUAL quotes with durable market revision',
  () => {
    let prisma: PrismaService;
    let market: MarketDataService;
    const profiles: { id: string; symbol: string }[] = [];
    const date = new Date('2026-11-30T00:00:00.000Z');
    const configuration = {
      get: (name: string) => {
        if (
          name === 'GHOSTFOLIO_NG' ||
          name === 'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
        )
          return true;
        if (name === 'CACHE_QUOTES_TTL') return 60000;
        return undefined;
      }
    };

    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL);
      if (
        url.protocol !== 'postgresql:' ||
        url.hostname !== '127.0.0.1' ||
        url.port !== '5433' ||
        url.pathname !== '/cash_test_mwr'
      ) {
        throw new Error('Isolated MWR PostgreSQL required');
      }
      prisma = new PrismaService(
        new ConfigService({ DATABASE_URL: url.toString(), LOG_LEVELS: '[]' })
      );
      await prisma.$connect();
      const [identity] = await prisma.$queryRaw<
        { database: string; port: number }[]
      >`
      SELECT current_database() AS database, inet_server_port() AS port
    `;
      expect(identity).toEqual({ database: 'cash_test_mwr', port: 5432 });
      market = new MarketDataService(prisma, configuration as never);
      const missing = `C05-MISSING-${randomUUID()}`;
      expect(
        (await captureManualQuoteRevisions(prisma, [missing])).get(missing)
      ).toMatch(/^[a-f0-9]{64}$/);
    });

    afterAll(async () => {
      if (!prisma) return;
      try {
        for (const { id, symbol } of profiles) {
          await prisma.marketData.deleteMany({
            where: { dataSource: 'MANUAL', symbol }
          });
          await prisma.symbolProfile.deleteMany({ where: { id } });
          await prisma.$executeRaw`
          DELETE FROM "PortfolioSnapshotRevision"
          WHERE scope = ${`asset:${id}`} OR scope = portfolio_snapshot_market_scope('MANUAL', ${symbol})
        `;
          await prisma.$executeRaw`
          DELETE FROM "PortfolioMarketSeriesGeneration" WHERE "dataSource" = 'MANUAL' AND symbol = ${symbol}
        `;
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    const publish = (symbol: string, marketPrice: number) =>
      market.updateMany({
        data: [
          {
            dataSource: DataSource.MANUAL,
            date,
            symbol,
            marketPrice,
            state: 'CLOSE'
          }
        ]
      });

    const fixture = async () => {
      const symbol = `C05-MANUAL-${randomUUID()}`;
      const profile = await prisma.symbolProfile.create({
        data: { dataSource: 'MANUAL', symbol, currency: 'USD' }
      });
      profiles.push({ id: profile.id, symbol });
      await publish(symbol, 100);
      return { dataSource: DataSource.MANUAL, symbol };
    };

    // Use real market write fences and PostgreSQL. The cache and delayed provider
    // are controlled to test concurrency deterministically, without network/TTL.
    const harness = () => {
      const entries = new Map<string, string>();
      const redis = {
        getQuoteKey: (item: { dataSource: DataSource; symbol: string }) =>
          `quote-${getAssetProfileIdentifier(item)}`,
        get: jest.fn(async (key: string) => entries.get(key)),
        set: jest.fn(async (key: string, value: string) => {
          entries.set(key, value);
        })
      };
      const read = async ({ symbols }: { symbols: string[] }) => {
        const pairs = await Promise.all(
          symbols.map(async (symbol) => {
            const row = await prisma.marketData.findFirstOrThrow({
              where: { dataSource: DataSource.MANUAL, symbol },
              orderBy: { date: 'desc' }
            });
            return [
              symbol,
              {
                currency: 'USD',
                dataSource: DataSource.MANUAL,
                marketPrice: row.marketPrice,
                marketState: 'delayed'
              }
            ] as const;
          })
        );
        return Object.fromEntries(pairs);
      };
      const getQuotes = jest.fn(read);
      const provider = {
        canHandle: jest.fn().mockReturnValue(true),
        getName: () => DataSource.MANUAL,
        getDataProviderInfo: () => ({ isPremium: false }),
        getQuotes
      };
      const service = new DataProviderService(
        configuration as never,
        [provider as never],
        market,
        prisma,
        {} as never,
        redis as never
      );
      return { entries, redis, read, getQuotes, service };
    };

    const value = (
      service: DataProviderService,
      item: { dataSource: DataSource; symbol: string },
      useCache = true
    ) =>
      service
        .getQuotes({ items: [item], useCache })
        .then((result) => result[getAssetProfileIdentifier(item)].marketPrice);

    it('immediately reads an ordinary price correction despite a warm cache; unrelated quotes remain reusable', async () => {
      const a = await fixture();
      const b = await fixture();
      const { entries, service, getQuotes } = harness();
      expect(await value(service, a)).toBe(100);
      expect(await value(service, b)).toBe(100);
      const oldKeys = [...entries.keys()];
      expect(oldKeys).toHaveLength(2);
      const before = await market.captureSplitWriteFence([a]);
      await publish(a.symbol, 110);
      expect(await market.captureSplitWriteFence([a])).toEqual(before);
      expect(await value(service, a)).toBe(110);
      expect(await value(service, b)).toBe(100);
      expect(getQuotes).toHaveBeenCalledTimes(3);
      expect(oldKeys.every((key) => entries.has(key))).toBe(true);
      expect(entries.size).toBe(3);
    });

    it('does not rebase a late old quote onto the new durable revision', async () => {
      const a = await fixture();
      const { entries, service, getQuotes, read } = harness();
      const captured = latch();
      const resume = latch();
      getQuotes.mockImplementationOnce(async (input) => {
        const result = await read(input);
        captured.release();
        await resume.wait;
        return result;
      });
      const old = value(service, a, false);
      // Propagate an early acquisition failure instead of hanging on the latch.
      await Promise.race([
        captured.wait,
        old.then(() => {
          throw new Error('Old acquisition did not pause');
        })
      ]);
      try {
        await publish(a.symbol, 110);
        expect(await value(service, a)).toBe(110);
      } finally {
        resume.release();
        await old;
      }
      expect(await old).toBe(100);
      expect(await value(service, a)).toBe(110);
      expect(getQuotes).toHaveBeenCalledTimes(2);
      expect(
        [...entries.values()].map((item) => JSON.parse(item).marketPrice).sort()
      ).toEqual([100, 110]);
    });

    it('binds persisted metadata and rollback-visible market tokens and deduplicates inputs', async () => {
      const a = await fixture();
      const b = await fixture();
      const symbols = [a.symbol, b.symbol, a.symbol];
      const initial = await captureManualQuoteRevisions(prisma, symbols);
      expect(initial.size).toBe(2);
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.marketData.updateMany({
            where: a,
            data: { marketPrice: 999 }
          });
          throw new Error('intentional rollback');
        })
      ).rejects.toThrow('intentional rollback');
      expect(await captureManualQuoteRevisions(prisma, symbols)).toEqual(
        initial
      );
      await prisma.symbolProfile.update({
        where: { dataSource_symbol: a },
        data: { name: 'C05 updated profile' }
      });
      const changed = await captureManualQuoteRevisions(prisma, symbols);
      expect(changed.get(a.symbol)).not.toBe(initial.get(a.symbol));
      expect(changed.get(b.symbol)).toBe(initial.get(b.symbol));
    });
  }
);
