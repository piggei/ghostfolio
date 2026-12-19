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
