import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import { RedisCacheModule } from './redis-cache.module';
import { RedisCacheService } from './redis-cache.service';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Durable portfolio revision with PostgreSQL and Redis',
  () => {
    let moduleA: TestingModule;
    let moduleB: TestingModule;
    let prisma: PrismaService;
    let otherPrisma: PrismaService;
    let cacheA: RedisCacheService;
    let cacheB: RedisCacheService;
    const users: string[] = [];
    const profiles: string[] = [];
    const keys = new Set<string>();
    const scope = (userId: string) => ({
      calculationType: PerformanceCalculationType.MWR,
      userCurrency: 'EUR',
      userId
    });
    const key = async (cache: RedisCacheService, userId: string) => {
      const result = await cache.getCurrentPortfolioSnapshotKey(scope(userId));
      keys.add(result);
      return result;
    };
    const createUser = async () => {
      const userId = randomUUID();
      users.push(userId);
      await prisma.user.create({ data: { id: userId } });
      return userId;
    };
    const createAccount = (userId: string) =>
      prisma.account.create({
        data: { currency: 'EUR', name: 'Revision fixture', userId }
      });
    const count = async (userId: string) => {
      const [result] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
      WHERE "scope" = ${`user:${userId}`}
    `;
      return result.count;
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
        process.env.GHOSTFOLIO_NG !== 'true'
      ) {
        throw new Error('Isolated MWR PostgreSQL and Redis required');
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
      otherPrisma = moduleB.get(PrismaService);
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
        if (prisma && users.length) {
          await prisma.cashEvent.deleteMany({
            where: { userId: { in: users } }
          });
          await prisma.order.deleteMany({ where: { userId: { in: users } } });
          await prisma.user.deleteMany({ where: { id: { in: users } } });
          await prisma.symbolProfile.deleteMany({
            where: { id: { in: profiles } }
          });
        }
        if (cacheA) {
          for (const snapshotKey of keys) await cacheA.remove(snapshotKey);
          for (const userId of users)
            await cacheA.remove(
              `portfolio-valuation-epoch-v3-${createHash('sha256').update(userId).digest('hex')}`
            );
        }
        // Remove only the markers of our random, deleted fixture users.
        if (prisma) {
          for (const userId of users)
            await prisma.$executeRaw`
          DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${`user:${userId}`}
        `;
        }
      } finally {
        await moduleB?.close();
        await moduleA?.close();
      }
    }, 30000);

    it('rejects an old Redis snapshot across instances after a committed cash change with failed notification', async () => {
      const userId = await createUser();
      const account = await createAccount(userId);
      const initial = await key(cacheA, userId);
      await cacheA.set(initial, 'old-snapshot', 60000);
      const countBefore = await count(userId);
      const emitter = new EventEmitter2();
      const failed = jest.fn(async () => {
        throw new Error('synthetic delivery failure');
      });
      emitter.on(PortfolioChangedEvent.getName(), failed);
      const cash = new CashManagementService(emitter, prisma);
      const opened = await cash.open({
        accountId: account.id,
        userId,
        date: '2026-10-01',
        balance: '100'
      });
      expect(failed).toHaveBeenCalledTimes(1);
      expect(await count(userId)).toBe(countBefore + 1);
      const afterOpen = await key(cacheB, userId);
      expect(afterOpen).not.toBe(initial);
      expect(await cacheB.get(initial)).toBe('old-snapshot');
      expect(await cacheB.get(afterOpen)).toBeUndefined();
      await cash.createEvent({
        accountId: account.id,
        userId,
        expectedRevision: opened.revision,
        event: { type: 'MOVEMENT', date: '2026-10-02', amount: '20' }
      });
      expect(failed).toHaveBeenCalledTimes(2);
      expect(await count(userId)).toBe(countBefore + 2);
      const afterEvent = await key(cacheA, userId);
      expect(afterEvent).not.toBe(afterOpen);
      // A worker still publishing into the pre-commit namespace cannot revive it.
      await cacheA.set(initial, 'late-snapshot', 60000);
      expect(await key(cacheB, userId)).toBe(afterEvent);
      expect(await cacheB.get(afterEvent)).toBeUndefined();
    }, 30000);

    it('does not rotate on rollback, rejects ABA and preserves another user', async () => {
      const userId = await createUser();
      const otherId = await createUser();
      const account = await createAccount(userId);
      const initial = await key(cacheA, userId);
      const otherKey = await key(cacheB, otherId);
      await expect(
        prisma.$transaction(
          async (tx) => {
            await tx.account.update({
              where: { id_userId: { id: account.id, userId } },
              data: { name: 'uncommitted' }
            });
            expect(await key(cacheB, userId)).toBe(initial);
            throw new Error('intentional rollback');
          },
          { timeout: 15000 }
        )
      ).rejects.toThrow('intentional rollback');
      expect(await key(cacheB, userId)).toBe(initial);
      const balance = await prisma.accountBalance.create({
        data: {
          accountId: account.id,
          userId,
          date: new Date('2026-10-01T00:00:00Z'),
          value: 100
        }
      });
      const changed = await key(cacheB, userId);
      expect(changed).not.toBe(initial);
      await prisma.accountBalance.delete({ where: { id: balance.id } });
      const restored = await key(cacheA, userId);
      expect(new Set([initial, changed, restored]).size).toBe(3);
      expect(await key(cacheA, otherId)).toBe(otherKey);
    }, 30000);

    it('covers order, tag relation, account tag and settings mutations without event delivery', async () => {
      const userId = await createUser();
      const account = await createAccount(userId);
      const profile = await prisma.symbolProfile.create({
        data: {
          currency: 'EUR',
          dataSource: 'MANUAL',
          symbol: `REV-${randomUUID()}`
        }
      });
      profiles.push(profile.id);
      let previous = await key(cacheA, userId);
      const changed = async () => {
        const current = await key(cacheB, userId);
        expect(current).not.toBe(previous);
        previous = current;
      };
      const order = await prisma.order.create({
        data: {
          accountId: account.id,
          accountUserId: userId,
          userId,
          symbolProfileId: profile.id,
          date: new Date('2026-10-01T00:00:00Z'),
          fee: 0,
          quantity: 1,
          unitPrice: 10,
          type: 'BUY'
        }
      });
      await changed();
      const tag = await prisma.tag.create({
        data: { name: 'Revision fixture', userId }
      });
      await changed();
      await prisma.$executeRaw`INSERT INTO "_OrderToTag" ("A", "B") VALUES (${order.id}, ${tag.id})`;
      await changed();
      await prisma.tagsOnAccounts.create({
        data: { accountId: account.id, tagId: tag.id, userId }
      });
      await changed();
      await prisma.settings.create({
        data: { userId, settings: { baseCurrency: 'EUR' } }
      });
      await changed();
      await prisma.$executeRaw`DELETE FROM "_OrderToTag" WHERE "A" = ${order.id} AND "B" = ${tag.id}`;
      await changed();
      await prisma.order.delete({ where: { id: order.id } });
      await changed();
    }, 30000);

    it('detects an earlier-started transaction committing after a later transaction and compaction', async () => {
      const userId = await createUser();
      const first = await createAccount(userId);
      const second = await createAccount(userId);
      const initial = await key(cacheA, userId);
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = prisma.$transaction(
        async (tx) => {
          await tx.account.update({
            where: { id_userId: { id: first.id, userId } },
            data: { name: 'first' }
          });
          enter();
          await gate;
        },
        { timeout: 15000 }
      );
      // Propagate setup failures instead of waiting indefinitely at the barrier.
      let compacted!: string;
      try {
        await Promise.race([
          entered,
          pending.then(() => {
            throw new Error('transaction ended before barrier');
          })
        ]);
        await otherPrisma.account.update({
          where: { id_userId: { id: second.id, userId } },
          data: { name: 'second' }
        });
        const later = await key(cacheB, userId);
        expect(later).not.toBe(initial);
        const [result] = await otherPrisma.$queryRaw<{ compacted: boolean }[]>`
        SELECT portfolio_snapshot_compact_revision(${`user:${userId}`}, 1) AS compacted
      `;
        expect(result.compacted).toBe(true);
        compacted = await key(cacheB, userId);
        expect(compacted).not.toBe(later);
        expect(await count(userId)).toBe(1);
      } finally {
        release();
        await pending;
      }
      expect(await key(cacheA, userId)).not.toBe(compacted);
      expect(await count(userId)).toBe(2);
    }, 30000);
  }
);
