import {
  HistoricalMarketData,
  MarketDataService
} from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Selective market revision with PostgreSQL',
  () => {
    let prisma: PrismaService;
    let revision: PortfolioSnapshotRevisionService;
    const users: string[] = [];
    const profiles: string[] = [];
    const symbols: string[] = [];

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
      revision = new PortfolioSnapshotRevisionService(prisma);
    });

    afterAll(async () => {
      if (!prisma) return;
      try {
        await prisma.order.deleteMany({ where: { userId: { in: users } } });
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.marketData.deleteMany({
          where: { dataSource: 'MANUAL', symbol: { in: symbols } }
        });
        await prisma.symbolProfile.deleteMany({
          where: { id: { in: profiles } }
        });
        for (const scope of [
          ...users.map((id) => `user:${id}`),
          ...profiles.map((id) => `asset:${id}`)
        ]) {
          await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${scope}`;
        }
        for (const symbol of symbols) {
          await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = portfolio_snapshot_market_scope('MANUAL', ${symbol})`;
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    it('aggregates historical upsert revisions and rolls back prices and markers together', async () => {
      const symbol = `REV-HISTORICAL-${randomUUID()}`;
      symbols.push(symbol);

      const identifier = {
        dataSource: 'MANUAL' as const,
        symbol
      };
      const service = new MarketDataService(prisma);

      const data: HistoricalMarketData[] = Array.from(
        { length: 401 },
        (_, index) => ({
          ...identifier,
          date: new Date(Date.UTC(2025, 0, index + 1)),
          marketPrice: 1.123456789 + index,
          isCarriedForward: index % 2 === 0,
          state: 'CLOSE'
        })
      );

      const markers = async () => {
        return prisma.$queryRaw<{ transactionId: string }[]>`
          SELECT "transactionId" FROM "PortfolioSnapshotRevision"
          WHERE "scope" = portfolio_snapshot_market_scope('MANUAL', ${symbol})
          ORDER BY "transactionId"
        `;
      };

      const readPrices = () =>
        prisma.marketData.findMany({
          where: identifier,
          orderBy: { date: 'asc' }
        });

      const fence = await service.captureSplitWriteFence([identifier]);

      const before = await markers();

      // The first batch contains both INSERT and UPDATE rows.
      await prisma.marketData.create({
        data: {
          ...data[0],
          marketPrice: 500,
          state: 'INTRADAY',
          isCarriedForward: false
        }
      });

      const [existing] = await readPrices();
      const seededMarkers = await markers();

      expect(seededMarkers).toHaveLength(before.length + 1);

      await service.upsertHistoricalData({
        data,
        writeFence: fence
      });

      const inserted = await readPrices();

      expect(inserted).toHaveLength(data.length);
      expect(inserted[0].id).toBe(existing.id);
      expect(inserted[0].createdAt).toEqual(existing.createdAt);

      expect(
        inserted.map((row) => ({
          dataSource: row.dataSource,
          date: row.date,
          isCarriedForward: row.isCarriedForward,
          marketPrice: row.marketPrice,
          state: row.state,
          symbol: row.symbol
        }))
      ).toEqual(data);

      expect(await markers()).toHaveLength(seededMarkers.length + 1);

      await service.upsertHistoricalData({
        data,
        writeFence: fence
      });

      expect(await readPrices()).toEqual(inserted);
      const committedMarkers = await markers();
      expect(committedMarkers).toHaveLength(seededMarkers.length + 2);

      // Make PostgreSQL reject the second batch through its enum cast,
      // without changing the table schema or installing test triggers.
      const invalid = data.map((row) => ({
        ...row,
        marketPrice: row.marketPrice + 100
      }));

      invalid[250] = {
        ...invalid[250],
        state: 'QUALIFICATION_INVALID_STATE' as HistoricalMarketData['state']
      };

      await expect(
        service.upsertHistoricalData({
          data: invalid,
          writeFence: fence
        })
      ).rejects.toMatchObject({ code: 'P2010' });

      expect(await readPrices()).toEqual(inserted);
      expect(await markers()).toEqual(committedMarkers);
    }, 30000);

    it('isolates instruments, aggregates bulk changes, rejects rollback and tracks profile changes', async () => {
      const fixture = async () => {
        const userId = randomUUID();
        const symbol = `REV-MARKET-${randomUUID()}`;
        users.push(userId);
        symbols.push(symbol);
        await prisma.user.create({ data: { id: userId } });
        const profile = await prisma.symbolProfile.create({
          data: { currency: 'EUR', dataSource: 'MANUAL', symbol }
        });
        profiles.push(profile.id);
        await prisma.order.create({
          data: {
            userId,
            symbolProfileId: profile.id,
            date: new Date('2026-10-01T00:00:00Z'),
            fee: 0,
            quantity: 1,
            unitPrice: 10,
            type: 'BUY'
          }
        });
        return { userId, profile, symbol };
      };
      const a = await fixture();
      const b = await fixture();
      const initial = await revision.getRevision(a.userId, 'EUR');
      const unrelated = await revision.getRevision(b.userId, 'EUR');
      const count = async () => {
        const [row] = await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
        WHERE "scope" = portfolio_snapshot_market_scope('MANUAL', ${a.symbol})
      `;
        return row.count;
      };
      const before = await count();
      await prisma.marketData.createMany({
        data: [1, 2].map((day) => ({
          dataSource: 'MANUAL',
          symbol: a.symbol,
          date: new Date(`2026-10-0${day}T00:00:00Z`),
          marketPrice: 10
        }))
      });
      expect(await count()).toBe(before + 1);
      const inserted = await revision.getRevision(a.userId, 'EUR');
      expect(inserted).not.toBe(initial);
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.marketData.updateMany({
            where: { dataSource: 'MANUAL', symbol: a.symbol },
            data: { marketPrice: 20 }
          });
          throw new Error('intentional rollback');
        })
      ).rejects.toThrow('intentional rollback');
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(inserted);
      await prisma.marketData.updateMany({
        where: { dataSource: 'MANUAL', symbol: a.symbol },
        data: { marketPrice: 30 }
      });
      const corrected = await revision.getRevision(a.userId, 'EUR');
      expect(corrected).not.toBe(inserted);
      await prisma.symbolProfile.update({
        where: { id: a.profile.id },
        data: { name: 'Updated fixture' }
      });
      const profileChanged = await revision.getRevision(a.userId, 'EUR');
      expect(profileChanged).not.toBe(corrected);
      await prisma.marketData.deleteMany({
        where: { dataSource: 'MANUAL', symbol: a.symbol }
      });
      expect(await revision.getRevision(a.userId, 'EUR')).not.toBe(
        profileChanged
      );
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);

      // Seed a backlog of distinct transaction markers for a fixture scope.
      // The production maintenance entry point must compact this shared scope
      // without changing unrelated portfolio identities.
      await prisma.$executeRaw`
        INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
        SELECT portfolio_snapshot_market_scope('MANUAL', ${a.symbol}),
          'fixture:' || n::text
        FROM generate_series(1, 129) AS n
      `;
      expect(await count()).toBeGreaterThan(128);
      const beforeCompaction = await revision.getRevision(a.userId, 'EUR');
      await revision.compactSharedScopes();
      expect(await count()).toBe(1);
      const afterCompaction = await revision.getRevision(a.userId, 'EUR');
      expect(afterCompaction).not.toBe(beforeCompaction);
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);
      await revision.compactSharedScopes();
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(afterCompaction);
    }, 30000);
  }
);
