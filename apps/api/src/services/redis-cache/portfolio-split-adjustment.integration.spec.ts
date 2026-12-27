import { AssetProfilesService } from '@ghostfolio/api/app/endpoints/asset-profiles/asset-profiles.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { AssetProfileDelistedError } from '@ghostfolio/api/services/data-provider/errors/asset-profile-delisted.error';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringProcessor } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.processor';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  DATA_GATHERING_QUEUE_PRIORITY_HIGH
} from '@ghostfolio/common/config';
import { getStartOfUtcDate } from '@ghostfolio/common/helper';

import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';

interface SplitState {
  generation: string;
  pending: boolean;
}

(enabled ? describe : describe.skip)(
  'Persistent split adjustment generations with PostgreSQL',
  () => {
    let prisma: PrismaService;
    let revision: PortfolioSnapshotRevisionService;
    const users: string[] = [];
    const profiles: string[] = [];
    const symbols: string[] = [];
    const priceDate = new Date('2026-09-01T00:00:00.000Z');
    const splitDate = new Date('2026-10-01T00:00:00.000Z');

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
          where: {
            dataSource: { in: ['YAHOO', 'MANUAL', 'FINANCIAL_MODELING_PREP'] },
            symbol: { in: symbols }
          }
        });
        // Profile deletion must also cascade to splits and their generations.
        await prisma.symbolProfile.deleteMany({
          where: { id: { in: profiles } }
        });
        for (const scope of [
          ...users.map((id) => `user:${id}`),
          ...profiles.map((id) => `asset:${id}`)
        ]) {
          await prisma.$executeRaw`
            DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${scope}
          `;
        }
        await prisma.portfolioMarketSeriesGeneration.deleteMany({
          where: { symbol: { in: symbols } }
        });
        for (const symbol of symbols) {
          for (const source of ['YAHOO', 'MANUAL', 'FINANCIAL_MODELING_PREP']) {
            await prisma.$executeRaw`
              DELETE FROM "PortfolioSnapshotRevision"
              WHERE "scope" = portfolio_snapshot_market_scope(${source}, ${symbol})
            `;
          }
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    const fixture = async () => {
      const userId = randomUUID();
      const symbol = `REV-SPLIT-${randomUUID()}`;
      users.push(userId);
      symbols.push(symbol);
      await prisma.user.create({ data: { id: userId } });
      const profile = await prisma.symbolProfile.create({
        data: { currency: 'EUR', dataSource: 'YAHOO', symbol }
      });
      profiles.push(profile.id);
      await prisma.order.create({
        data: {
          userId,
          symbolProfileId: profile.id,
          date: priceDate,
          fee: 0,
          quantity: 1,
          unitPrice: 100,
          type: 'BUY'
        }
      });
      await prisma.marketData.create({
        data: {
          dataSource: 'YAHOO',
          symbol,
          date: priceDate,
          marketPrice: 100,
          state: 'CLOSE'
        }
      });
      return { userId, profileId: profile.id, symbol };
    };

    const readState = async (
      profileId: string,
      db: Prisma.TransactionClient = prisma
    ) => {
      const [state] = await db.$queryRaw<SplitState[]>`
        SELECT "generation"::text AS generation, "pending"
        FROM "PortfolioSplitAdjustment" WHERE "symbolProfileId" = ${profileId}
      `;
      return state;
    };

    const countMarkers = async (profileId: string) => {
      const [row] = await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
        WHERE "scope" = ${`asset:${profileId}`}
      `;
      return row.count;
    };

    const complete = async (
      profileId: string,
      generation: string,
      db: Prisma.TransactionClient = prisma
    ) => {
      const [row] = await db.$queryRaw<{ completed: boolean }[]>`
        SELECT portfolio_snapshot_complete_split_adjustment(
          ${profileId}, ${generation}::uuid
        ) AS completed
      `;
      return row.completed;
    };

    const createSplit = (profileId: string) =>
      prisma.assetProfileSplit.create({
        data: {
          symbolProfileId: profileId,
          date: splitDate,
          numerator: 2,
          denominator: 1
        }
      });

    const readPrice = async (symbol: string) =>
      (
        await prisma.marketData.findUniqueOrThrow({
          where: {
            dataSource_symbol_date: {
              dataSource: 'YAHOO',
              symbol,
              date: priceDate
            }
          }
        })
      ).marketPrice;

    const writePrice = (
      db: Prisma.TransactionClient,
      symbol: string,
      marketPrice: number
    ) =>
      db.marketData.update({
        data: { marketPrice },
        where: {
          dataSource_symbol_date: {
            dataSource: 'YAHOO',
            symbol,
            date: priceDate
          }
        }
      });

    it('persists replacement prices only for the current split generation', async () => {
      const a = await fixture();
      const service = new MarketDataService(prisma);
      const split = await createSplit(a.profileId);
      const first = await readState(a.profileId);
      await prisma.assetProfileSplit.update({
        where: { id: split.id },
        data: { numerator: 3 }
      });
      const current = await readState(a.profileId);
      const replace = (generation: string, marketPrice: number) =>
        service.replaceForSplitAdjustment({
          dataSource: 'YAHOO',
          symbol: a.symbol,
          symbolProfileId: a.profileId,
          generation,
          data: [{ date: priceDate, isCarriedForward: false, marketPrice }]
        });
      await expect(replace(first.generation, 50)).rejects.toThrow('Superseded');
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await readState(a.profileId)).toEqual(current);
      await replace(current.generation, 33);
      expect(await readPrice(a.symbol)).toBe(33);
      expect(await readState(a.profileId)).toEqual({
        generation: current.generation,
        pending: false
      });
      await expect(replace(current.generation, 99)).rejects.toThrow(
        'Superseded'
      );
      expect(await readPrice(a.symbol)).toBe(33);
    }, 30000);

    it('rolls back completion on incomplete history and rejects empty or invalid inputs', async () => {
      const a = await fixture();
      const service = new MarketDataService(prisma);
      await createSplit(a.profileId);
      const current = await readState(a.profileId);
      const before = await revision.getRevision(a.userId, 'EUR');
      const replace = (
        data: { date: Date; isCarriedForward: boolean; marketPrice: number }[]
      ) =>
        service.replaceForSplitAdjustment({
          dataSource: 'YAHOO',
          symbol: a.symbol,
          symbolProfileId: a.profileId,
          generation: current.generation,
          data
        });
      await expect(replace([])).rejects.toThrow('empty');
      await expect(
        replace([{ date: priceDate, isCarriedForward: false, marketPrice: 0 }])
      ).rejects.toThrow('Invalid');
      await expect(
        replace([{ date: splitDate, isCarriedForward: false, marketPrice: 50 }])
      ).rejects.toThrow('Incomplete');
      expect(await readState(a.profileId)).toEqual(current);
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(before);
    }, 30000);

    it('marks bulk creation, reverse split and deletion transactionally and isolates unrelated assets', async () => {
      const a = await fixture();
      const b = await fixture();
      const initial = await revision.getRevision(a.userId, 'EUR');
      const unrelated = await revision.getRevision(b.userId, 'EUR');
      const count = await countMarkers(a.profileId);
      expect(await readState(a.profileId)).toBeUndefined();

      await prisma.assetProfileSplit.createMany({
        data: [splitDate, new Date('2026-11-01T00:00:00.000Z')].map((date) => ({
          symbolProfileId: a.profileId,
          date,
          numerator: 2,
          denominator: 1
        }))
      });
      const first = await readState(a.profileId);
      expect(first.pending).toBe(true);
      expect(await countMarkers(a.profileId)).toBe(count + 1);
      const afterInsert = await revision.getRevision(a.userId, 'EUR');
      expect(afterInsert).not.toBe(initial);

      await prisma.assetProfileSplit.upsert({
        create: {
          symbolProfileId: a.profileId,
          date: splitDate,
          numerator: 1,
          denominator: 3
        },
        update: { numerator: 1, denominator: 3 },
        where: {
          symbolProfileId_date: {
            symbolProfileId: a.profileId,
            date: splitDate
          }
        }
      });
      const reverse = await readState(a.profileId);
      expect(reverse.pending).toBe(true);
      expect(reverse.generation).not.toBe(first.generation);
      expect(await complete(a.profileId, first.generation)).toBe(false);
      const afterReverse = await revision.getRevision(a.userId, 'EUR');
      expect(afterReverse).not.toBe(afterInsert);

      await prisma.assetProfileSplit.deleteMany({
        where: { symbolProfileId: a.profileId }
      });
      const deleted = await readState(a.profileId);
      expect(deleted.pending).toBe(true);
      expect(deleted.generation).not.toBe(reverse.generation);
      const afterDelete = await revision.getRevision(a.userId, 'EUR');
      expect(afterDelete).not.toBe(afterReverse);
      await prisma.assetProfileSplit.deleteMany({
        where: { symbolProfileId: a.profileId }
      });
      expect(await readState(a.profileId)).toEqual(deleted);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(afterDelete);
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);
      expect(await readState(b.profileId)).toBeUndefined();
    }, 30000);

    it('rolls back the split mutation, pending generation and revision together', async () => {
      const a = await fixture();
      const split = await createSplit(a.profileId);
      const initial = await readState(a.profileId);
      const before = await revision.getRevision(a.userId, 'EUR');
      const count = await countMarkers(a.profileId);

      await expect(
        prisma.$transaction(async (tx) => {
          await tx.assetProfileSplit.update({
            data: { numerator: 1, denominator: 5 },
            where: { id: split.id }
          });
          const staged = await readState(a.profileId, tx);
          expect(staged.pending).toBe(true);
          expect(staged.generation).not.toBe(initial.generation);
          throw new Error('intentional split rollback');
        })
      ).rejects.toThrow('intentional split rollback');

      expect(await readState(a.profileId)).toEqual(initial);
      expect(await countMarkers(a.profileId)).toBe(count);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(before);
      expect(
        await prisma.assetProfileSplit.findUnique({ where: { id: split.id } })
      ).toEqual(expect.objectContaining({ numerator: 2, denominator: 1 }));
    }, 30000);

    it('completes only the current generation in the same transaction as price persistence', async () => {
      const a = await fixture();
      await createSplit(a.profileId);
      const pending = await readState(a.profileId);
      const before = await revision.getRevision(a.userId, 'EUR');

      // A failure even after the compare-and-set must roll back both writes.
      await expect(
        prisma.$transaction(async (tx) => {
          await writePrice(tx, a.symbol, 50);
          expect(await complete(a.profileId, pending.generation, tx)).toBe(
            true
          );
          expect((await readState(a.profileId, tx)).pending).toBe(false);
          throw new Error('intentional price rollback');
        })
      ).rejects.toThrow('intentional price rollback');
      expect(await readState(a.profileId)).toEqual(pending);
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(before);

      await prisma.$transaction(async (tx) => {
        await writePrice(tx, a.symbol, 50);
        expect(await complete(a.profileId, pending.generation, tx)).toBe(true);
      });
      expect(await readState(a.profileId)).toEqual({
        ...pending,
        pending: false
      });
      expect(await readPrice(a.symbol)).toBe(50);
      const after = await revision.getRevision(a.userId, 'EUR');
      expect(after).not.toBe(before);
      expect(await complete(a.profileId, pending.generation)).toBe(false);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(after);
    }, 30000);

    it('rejects a stale overlapping price transaction after a newer split commits', async () => {
      const a = await fixture();
      const split = await createSplit(a.profileId);
      const original = await readState(a.profileId);
      let markReady!: () => void;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        markReady = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const worker = prisma.$transaction(
        async (tx) => {
          const captured = await readState(a.profileId, tx);
          markReady();
          await gate;
          await writePrice(tx, a.symbol, 50);
          if (!(await complete(a.profileId, captured.generation, tx))) {
            throw new Error('superseded split generation');
          }
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: 15000
        }
      );
      // Attach rejection handling immediately, including unexpected early exits.
      const outcome = worker.then(
        () => undefined,
        (error: Error) => error
      );
      try {
        await Promise.race([
          ready,
          outcome.then((error) => {
            throw (
              error ??
              new Error('worker exited before acquiring its generation')
            );
          })
        ]);
        await prisma.assetProfileSplit.update({
          data: { numerator: 3, denominator: 1 },
          where: { id: split.id }
        });
        const current = await readState(a.profileId);
        expect(current.pending).toBe(true);
        expect(current.generation).not.toBe(original.generation);
      } finally {
        release();
        await outcome;
      }
      expect(await outcome).toEqual(
        expect.objectContaining({ message: 'superseded split generation' })
      );
      expect(await readPrice(a.symbol)).toBe(100);
      expect((await readState(a.profileId)).pending).toBe(true);
    }, 30000);

    it('fences ordinary replacement, incremental and single-date writes across a complete split', async () => {
      const a = await fixture();
      const service = new MarketDataService(prisma);
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const data = [
        {
          ...identifier,
          date: priceDate,
          isCarriedForward: false,
          marketPrice: 99,
          state: 'CLOSE' as const
        }
      ];
      const old = await service.captureSplitWriteFence([identifier]);
      expect(old).toEqual([
        {
          ...identifier,
          profileId: a.profileId,
          generation: null,
          seriesGeneration: null,
          pending: false
        }
      ]);
      await createSplit(a.profileId);
      const pending = await readState(a.profileId);
      const during = await service.captureSplitWriteFence([identifier]);
      expect(during[0].pending).toBe(true);
      await expect(
        service.updateMany({ data, writeFence: old })
      ).rejects.toThrow('Superseded or pending');
      await expect(
        service.upsertHistoricalData({ data, writeFence: old })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await readPrice(a.symbol)).toBe(100);
      await service.replaceForSplitAdjustment({
        ...identifier,
        symbolProfileId: a.profileId,
        generation: pending.generation,
        data: [{ date: priceDate, isCarriedForward: false, marketPrice: 50 }]
      });
      await expect(
        service.replaceForSymbol({ ...identifier, data, writeFence: old })
      ).rejects.toThrow('Superseded or pending');
      await expect(
        service.updateMany({ data, writeFence: during })
      ).rejects.toThrow('Superseded or pending');

      for (const writeFence of [old, during]) {
        await expect(
          service.upsertHistoricalData({ data, writeFence })
        ).rejects.toBeInstanceOf(ConflictException);
      }
      expect(await readPrice(a.symbol)).toBe(50);
      const write = jest.fn(async (tx: Prisma.TransactionClient) =>
        writePrice(tx, a.symbol, 99)
      );
      await expect(
        service.withSplitWriteFence({ identifier, fence: old, write })
      ).rejects.toThrow('Superseded or pending');
      expect(write).not.toHaveBeenCalled();
      expect(await readPrice(a.symbol)).toBe(50);
      const fresh = await service.captureSplitWriteFence([identifier]);
      expect(fresh[0]).toEqual({
        ...identifier,
        profileId: a.profileId,
        generation: pending.generation,
        seriesGeneration: null,
        pending: false
      });
      await service.updateMany({
        data: [{ ...data[0], marketPrice: 51 }],
        writeFence: fresh
      });
      expect(await readPrice(a.symbol)).toBe(51);

      await service.upsertHistoricalData({
        data: [{ ...data[0], marketPrice: 52 }],
        writeFence: fresh
      });
      expect(await readPrice(a.symbol)).toBe(52);
    }, 30000);

    it('skips only superseded instruments in an ordinary batch', async () => {
      const a = await fixture();
      const b = await fixture();
      const service = new MarketDataService(prisma);
      const identifiers = [a, b].map(({ symbol }) => ({
        dataSource: 'YAHOO' as const,
        symbol
      }));
      const fence = await service.captureSplitWriteFence(identifiers);
      await createSplit(a.profileId);
      const data = identifiers.map((item) => ({
        ...item,
        date: priceDate,
        marketPrice: 77,
        state: 'CLOSE' as const
      }));
      const written = await service.updateMany({
        data,
        writeFence: fence,
        skipSuperseded: true
      });
      expect(written.map(({ symbol }) => symbol)).toEqual([b.symbol]);
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await readPrice(b.symbol)).toBe(77);

      await expect(
        service.upsertHistoricalData({
          data: data.map((row) => ({
            ...row,
            marketPrice: 88,
            isCarriedForward: false
          })),
          writeFence: fence
        })
      ).rejects.toBeInstanceOf(ConflictException);

      expect(await readPrice(a.symbol)).toBe(100);
      expect(await readPrice(b.symbol)).toBe(77);
    }, 30000);

    it('revalidates historical bulk after waiting for a concurrent split mutation', async () => {
      const a = await fixture();
      const service = new MarketDataService(prisma);
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const fence = await service.captureSplitWriteFence([identifier]);

      const data = Array.from({ length: 201 }, (_, index) => ({
        ...identifier,
        date: new Date(priceDate.getTime() - index * 86400000),
        marketPrice: 99,
        isCarriedForward: false,
        state: 'CLOSE' as const
      }));

      let entered!: (pid: number) => void;
      let release!: () => void;

      const ready = new Promise<number>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const splitResult = prisma
        .$transaction(
          async (tx) => {
            const [row] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid
          `;

            await tx.assetProfileSplit.create({
              data: {
                symbolProfileId: a.profileId,
                date: splitDate,
                numerator: 2,
                denominator: 1
              }
            });

            entered(row.pid);
            await gate;
          },
          { timeout: 15000 }
        )
        .then(
          () => undefined,
          (error: unknown) => error
        );

      let bulkResult: Promise<unknown> | undefined;

      try {
        const holderPid = await Promise.race([
          ready,
          splitResult.then((error) => {
            throw error instanceof Error
              ? error
              : new Error('Split transaction exited too early', {
                  cause: error
                });
          })
        ]);

        bulkResult = service
          .upsertHistoricalData({
            data,
            writeFence: fence
          })
          .then(
            () => undefined,
            (error: unknown) => error
          );

        let waiting = false;

        for (let attempt = 0; attempt < 40 && !waiting; attempt++) {
          const [row] = await prisma.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory'
                AND NOT granted
                AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `;

          waiting = row.waiting;

          if (!waiting) {
            await new Promise<void>((resolve) => setTimeout(resolve, 50));
          }
        }

        expect(waiting).toBe(true);
        expect(await readPrice(a.symbol)).toBe(100);

        release();

        expect(await splitResult).toBeUndefined();
        expect(await bulkResult).toBeInstanceOf(ConflictException);

        expect((await readState(a.profileId)).pending).toBe(true);
        expect(await readPrice(a.symbol)).toBe(100);
        expect(await prisma.marketData.count({ where: identifier })).toBe(1);
      } finally {
        release();
        await splitResult;

        if (bulkResult) {
          await bulkResult;
        }
      }
    }, 30000);

    it('serializes a split mutation behind an already fenced ordinary write', async () => {
      const a = await fixture();
      const service = new MarketDataService(prisma);
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const fence = await service.captureSplitWriteFence([identifier]);
      let entered!: () => void;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ordinary = service.withSplitWriteFence({
        identifier,
        fence,
        write: async (tx) => {
          entered();
          await gate;
          await writePrice(tx, a.symbol, 101);
        }
      });
      const ordinaryResult = ordinary.then(
        () => undefined,
        (error: Error) => error
      );
      let splitResult: Promise<unknown> | undefined;
      try {
        await Promise.race([
          ready,
          ordinaryResult.then((error) => {
            throw error ?? new Error('ordinary write exited too early');
          })
        ]);
        let enteredSplit!: (pid: number) => void;
        const splitReady = new Promise<number>((resolve) => {
          enteredSplit = resolve;
        });
        splitResult = prisma
          .$transaction(
            async (tx) => {
              const [row] = await tx.$queryRaw<
                { pid: number }[]
              >`SELECT pg_backend_pid() AS pid`;
              enteredSplit(row.pid);
              await tx.assetProfileSplit.create({
                data: {
                  symbolProfileId: a.profileId,
                  date: splitDate,
                  numerator: 2,
                  denominator: 1
                }
              });
            },
            { timeout: 15000 }
          )
          .then(
            () => undefined,
            (error: Error) => error
          );
        const pid = await Promise.race([
          splitReady,
          splitResult.then((error) => {
            throw error ?? new Error('split did not wait for ordinary write');
          })
        ]);
        let waiting = false;
        for (let attempt = 0; attempt < 40 && !waiting; attempt++) {
          const [row] = await prisma.$queryRaw<
            { waiting: boolean }[]
          >`SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE pid = ${pid} AND locktype = 'advisory' AND NOT granted
          ) AS waiting`;
          waiting = row.waiting;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiting).toBe(true);
        expect(await readState(a.profileId)).toBeUndefined();
      } finally {
        release();
        await ordinaryResult;
        await splitResult;
      }
      expect(await ordinaryResult).toBeUndefined();
      expect(await splitResult).toBeUndefined();
      expect(await readPrice(a.symbol)).toBe(101);
      expect((await readState(a.profileId)).pending).toBe(true);
    }, 30000);

    it('replaces past intraday rows and invalidates only the affected current-day quote', async () => {
      const a = await fixture();
      const b = await fixture();
      const service = new MarketDataService(prisma);
      const today = getStartOfUtcDate(new Date());
      const past = new Date(priceDate.getTime() + 86400000);
      await prisma.marketData.createMany({
        data: [
          {
            dataSource: 'YAHOO',
            symbol: a.symbol,
            date: past,
            marketPrice: 101,
            state: 'INTRADAY'
          },
          {
            dataSource: 'YAHOO',
            symbol: a.symbol,
            date: today,
            marketPrice: 102,
            state: 'INTRADAY'
          },
          {
            dataSource: 'YAHOO',
            symbol: b.symbol,
            date: today,
            marketPrice: 103,
            state: 'INTRADAY'
          }
        ]
      });
      await createSplit(a.profileId);
      const pending = await readState(a.profileId);
      await service.replaceForSplitAdjustment({
        dataSource: 'YAHOO',
        symbol: a.symbol,
        symbolProfileId: a.profileId,
        generation: pending.generation,
        data: [priceDate, past].map((date) => ({
          date,
          isCarriedForward: false,
          marketPrice: 50
        }))
      });
      expect(
        await prisma.marketData.findMany({
          where: { dataSource: 'YAHOO', symbol: a.symbol },
          orderBy: { date: 'asc' },
          select: { date: true, marketPrice: true, state: true }
        })
      ).toEqual([
        { date: priceDate, marketPrice: 50, state: 'CLOSE' },
        { date: past, marketPrice: 50, state: 'CLOSE' }
      ]);
      expect(
        await prisma.marketData.findUnique({
          where: {
            dataSource_symbol_date: {
              dataSource: 'YAHOO',
              symbol: b.symbol,
              date: today
            }
          }
        })
      ).toEqual(
        expect.objectContaining({ marketPrice: 103, state: 'INTRADAY' })
      );
    }, 30000);

    it('rejects guarded snapshot revisions only for portfolios with a pending dependency', async () => {
      const a = await fixture();
      const b = await fixture();
      const service = new MarketDataService(prisma);
      const before = await revision.getRevision(a.userId, 'EUR', true);
      const unrelated = await revision.getRevision(b.userId, 'EUR', true);
      expect(before).toMatch(/^durable-v5-/);
      await createSplit(a.profileId);
      await expect(revision.getRevision(a.userId, 'EUR', true)).rejects.toThrow(
        'Portfolio split adjustment pending'
      );
      expect(await revision.getRevision(b.userId, 'EUR', true)).toBe(unrelated);
      const pending = await readState(a.profileId);
      await service.replaceForSplitAdjustment({
        dataSource: 'YAHOO',
        symbol: a.symbol,
        symbolProfileId: a.profileId,
        generation: pending.generation,
        data: [{ date: priceDate, isCarriedForward: false, marketPrice: 50 }]
      });
      expect(await revision.getRevision(a.userId, 'EUR', true)).not.toBe(
        before
      );
      expect(await revision.getRevision(b.userId, 'EUR', true)).toBe(unrelated);
    }, 30000);

    it('recovers a failed enqueue across service instances and claims each generation only once per cooldown', async () => {
      const a = await fixture();
      const split = await createSplit(a.profileId);
      const service = new MarketDataService(prisma, {
        get: () => true
      } as never);
      const failedQueue = {
        addBulk: jest
          .fn()
          .mockRejectedValue(new Error('synthetic queue outage'))
      };
      const workingQueue = { addBulk: jest.fn().mockResolvedValue([]) };
      const scheduler = (queue: typeof failedQueue) =>
        new DataGatheringService(
          [],
          queue as never,
          {} as never,
          {} as never,
          service,
          prisma,
          {} as never,
          {} as never
        );
      const generation = (await readState(a.profileId)).generation;
      await scheduler(failedQueue).schedulePendingSplitAdjustments({
        symbolProfileId: a.profileId
      });
      expect(failedQueue.addBulk).toHaveBeenCalledTimes(1);
      expect((await readState(a.profileId)).pending).toBe(true);
      await scheduler(workingQueue).schedulePendingSplitAdjustments({
        symbolProfileId: a.profileId
      });
      expect(workingQueue.addBulk).not.toHaveBeenCalled();
      await prisma.$executeRaw`UPDATE "PortfolioSplitAdjustment" SET "lastAttemptAt" =
        (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '6 minutes' WHERE "symbolProfileId" = ${a.profileId}`;
      await Promise.all([
        scheduler(workingQueue).schedulePendingSplitAdjustments({
          symbolProfileId: a.profileId
        }),
        scheduler(workingQueue).schedulePendingSplitAdjustments({
          symbolProfileId: a.profileId
        })
      ]);
      expect(workingQueue.addBulk).toHaveBeenCalledTimes(1);
      const [job] = workingQueue.addBulk.mock.calls[0][0];
      expect(job.data).toEqual(
        expect.objectContaining({
          dataSource: 'YAHOO',
          symbol: a.symbol,
          force: true,
          splitAdjustment: { generation, symbolProfileId: a.profileId }
        })
      );
      expect(job.data.date.getTime()).toBeLessThanOrEqual(priceDate.getTime());
      await prisma.assetProfileSplit.update({
        where: { id: split.id },
        data: { numerator: 3 }
      });
      const next = await readState(a.profileId);
      expect(next.generation).not.toBe(generation);
      await scheduler(workingQueue).schedulePendingSplitAdjustments({
        symbolProfileId: a.profileId
      });
      expect(workingQueue.addBulk).toHaveBeenCalledTimes(2);
      expect(
        workingQueue.addBulk.mock.calls[1][0][0].data.splitAdjustment.generation
      ).toBe(next.generation);
    }, 30000);

    it('fences explicit price updates and their legacy deletions during a pending split', async () => {
      const a = await fixture();
      const b = await fixture();
      const service = new MarketDataService(prisma, {
        get: () => true
      } as never);
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const legacyDate = new Date(priceDate.getTime() + 3600000);
      await prisma.marketData.create({
        data: {
          ...identifier,
          date: legacyDate,
          marketPrice: 110,
          state: 'CLOSE'
        }
      });
      const data = [
        {
          ...identifier,
          date: priceDate,
          marketPrice: 101,
          state: 'CLOSE' as const
        }
      ];
      const whereToDelete = { ...identifier, date: { in: [legacyDate] } };
      const count = () =>
        prisma.marketData.count({ where: { ...identifier, date: legacyDate } });
      await expect(
        service.updateMany({
          data,
          whereToDelete: { ...whereToDelete, symbol: b.symbol }
        })
      ).rejects.toThrow('Unsafe fenced market data deletion');
      expect(await readPrice(b.symbol)).toBe(100);
      const capture = service.captureSplitWriteFence.bind(service);
      const spy = jest
        .spyOn(service, 'captureSplitWriteFence')
        .mockImplementationOnce(async (...args) => {
          const fence = await capture(...args);
          await createSplit(a.profileId);
          return fence;
        });
      try {
        await expect(
          service.updateMany({ data, whereToDelete })
        ).rejects.toBeInstanceOf(ConflictException);
      } finally {
        spy.mockRestore();
      }
      await expect(
        service.updateMany({ data, whereToDelete })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await count()).toBe(1);
      expect(await readPrice(a.symbol)).toBe(100);
      const pending = await readState(a.profileId);
      await service.replaceForSplitAdjustment({
        ...identifier,
        symbolProfileId: a.profileId,
        generation: pending.generation,
        data: [{ date: priceDate, isCarriedForward: false, marketPrice: 50 }]
      });
      expect(await count()).toBe(0);
      // A fresh user-supplied correction can now atomically remove a legacy
      // timestamp, without touching unrelated instruments.
      await prisma.marketData.create({
        data: {
          ...identifier,
          date: legacyDate,
          marketPrice: 55,
          state: 'CLOSE'
        }
      });
      await service.updateMany({
        data: [{ ...data[0], marketPrice: 51 }],
        whereToDelete
      });
      expect(await count()).toBe(0);
      expect(await readPrice(a.symbol)).toBe(51);
      expect(await readPrice(b.symbol)).toBe(100);
    }, 30000);

    it('rejects a merge with a pending split deletion and permits it after certification', async () => {
      const a = await fixture();
      const b = await fixture();
      const market = new MarketDataService(prisma, {
        get: () => true
      } as never);
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = { dataSource: 'YAHOO' as const, symbol: b.symbol };
      const service = new AssetProfilesService(
        {} as never,
        {} as never,
        { isBenchmark: jest.fn().mockResolvedValue(false) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        market,
        prisma,
        {} as never,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([{ id: b.profileId }])
        } as never
      );
      const gather = jest
        .spyOn(service, 'gatherSymbolAndEmitPortfolioChangedEvents')
        .mockResolvedValue(undefined);
      const split = await createSplit(a.profileId);
      await prisma.assetProfileSplit.delete({ where: { id: split.id } });
      expect(
        await prisma.assetProfileSplit.count({
          where: { symbolProfileId: a.profileId }
        })
      ).toBe(0);
      expect((await readState(a.profileId)).pending).toBe(true);
      await expect(
        service.mergeAssetProfile(source, target)
      ).rejects.toBeInstanceOf(ConflictException);
      expect(gather).not.toHaveBeenCalled();
      expect(await readPrice(a.symbol)).toBe(100);
      expect(
        await prisma.order.count({
          where: { userId: a.userId, symbolProfileId: a.profileId }
        })
      ).toBe(1);
      const extraDate = new Date(priceDate.getTime() - 86400000);
      const pending = await readState(a.profileId);
      await market.replaceForSplitAdjustment({
        ...source,
        symbolProfileId: a.profileId,
        generation: pending.generation,
        data: [priceDate, extraDate].map((date) => ({
          date,
          isCarriedForward: false,
          marketPrice: 80
        }))
      });
      const preMerge = await market.captureSplitWriteFence([source, target]);
      await expect(service.mergeAssetProfile(source, target)).resolves.toEqual({
        id: b.profileId
      });
      const postMerge = await market.captureSplitWriteFence([source, target]);
      expect(postMerge).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...source,
            profileId: null,
            seriesGeneration: expect.any(String)
          }),
          expect.objectContaining({
            ...target,
            profileId: b.profileId,
            seriesGeneration: expect.any(String)
          })
        ])
      );
      const staleMergeWrite = jest.fn(async () => undefined);
      await expect(
        market.withSplitWriteFence({
          identifier: target,
          fence: preMerge,
          write: staleMergeWrite
        })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(staleMergeWrite).not.toHaveBeenCalled();
      expect(
        await prisma.order.count({
          where: { userId: a.userId, symbolProfileId: b.profileId }
        })
      ).toBe(1);
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toBeNull();
      expect(await prisma.marketData.count({ where: source })).toBe(0);
      expect(await readPrice(b.symbol)).toBe(100);
      expect(
        await prisma.marketData.findUnique({
          where: { dataSource_symbol_date: { ...target, date: extraDate } }
        })
      ).toEqual(expect.objectContaining({ marketPrice: 80 }));
      expect(gather).toHaveBeenCalledTimes(1);
    }, 30000);

    const coordinatedAdmin = () => {
      const market = new MarketDataService(prisma, {
        get: () => true
      } as never);
      const schedulePendingSplitAdjustments = jest.fn().mockResolvedValue([]);
      const symbolProfiles = new SymbolProfileService(prisma);
      const admin = new AssetProfilesService(
        {} as never,
        new AssetProfileSplitService(prisma),
        {} as never,
        { schedulePendingSplitAdjustments } as never,
        {} as never,
        {} as never,
        {} as never,
        market,
        prisma,
        {} as never,
        symbolProfiles
      );
      return { market, admin, schedulePendingSplitAdjustments, symbolProfiles };
    };

    const emptyDestination = () => {
      const symbol = `REV-SPLIT-${randomUUID()}`;
      symbols.push(symbol);
      return { dataSource: 'YAHOO' as const, symbol };
    };

    it('rolls back imported profile creation and all initial prices on a failed price write', async () => {
      const identifier = emptyDestination();
      const { market } = coordinatedAdmin();
      const [basis] = await market.captureImportProfileBases([identifier]);
      const assetProfile = {
        ...identifier,
        currency: 'EUR',
        name: 'Imported instrument'
      };
      const quote = {
        ...identifier,
        date: priceDate,
        marketPrice: 42,
        state: 'CLOSE' as const
      };
      await expect(
        market.createImportedProfile({
          assetProfile,
          basis,
          userId: randomUUID(),
          data: [quote, { ...quote, date: 'invalid-date' }]
        })
      ).rejects.toThrow();
      expect(await prisma.symbolProfile.count({ where: identifier })).toBe(0);
      expect(await prisma.marketData.count({ where: identifier })).toBe(0);
      expect(await market.captureImportProfileBases([identifier])).toEqual([
        basis
      ]);
      const committed = await market.createImportedProfile({
        assetProfile,
        basis,
        userId: randomUUID(),
        data: [quote]
      });
      profiles.push(committed.profileId);
      expect(committed.profileId).toEqual(expect.any(String));
      expect(await market.captureImportProfileBases([identifier])).toEqual([
        committed
      ]);
      expect(await readPrice(identifier.symbol)).toBe(42);
    }, 30000);

    it('rejects imported prices selected before a profile replacement, metadata change or series rotation', async () => {
      const identifier = emptyDestination();
      const { market } = coordinatedAdmin();
      const original = await prisma.symbolProfile.create({
        data: { ...identifier, currency: 'EUR' }
      });
      profiles.push(original.id);
      const [selected] = await market.captureImportProfileBases([identifier]);
      await market.deleteCoordinatedProfileData({
        identifier,
        expectedProfileId: original.id
      });
      const replacement = await prisma.symbolProfile.create({
        data: { ...identifier, currency: 'EUR' }
      });
      profiles.push(replacement.id);
      const write = (basis: typeof selected) =>
        market.updateImportedPrices({
          basis,
          userId: randomUUID(),
          data: [
            { ...identifier, date: priceDate, marketPrice: 99, state: 'CLOSE' }
          ]
        });
      await expect(write(selected)).rejects.toBeInstanceOf(ConflictException);
      const [beforeMetadata] = await market.captureImportProfileBases([
        identifier
      ]);
      await prisma.symbolProfile.update({
        where: { id: replacement.id },
        data: { currency: 'USD' }
      });
      await expect(write(beforeMetadata)).rejects.toBeInstanceOf(
        ConflictException
      );
      const [beforeSeries] = await market.captureImportProfileBases([
        identifier
      ]);
      await market.deleteMany(identifier);
      await expect(write(beforeSeries)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(await prisma.marketData.count({ where: identifier })).toBe(0);
      const [fresh] = await market.captureImportProfileBases([identifier]);
      await write(fresh);
      expect(await readPrice(identifier.symbol)).toBe(99);
    }, 30000);

    it('atomically replaces all legacy observations only when every stored UTC day is covered', async () => {
      const a = await fixture();
      const b = await fixture();
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const service = new MarketDataService(prisma);
      const priorDay = new Date(priceDate.getTime() - 86400000);
      const sameDayLegacy = new Date(priceDate.getTime() + 3600000);
      const priorDayLegacy = new Date(priceDate.getTime() - 3600000);
      await prisma.marketData.createMany({
        data: [sameDayLegacy, priorDayLegacy].map((date) => ({
          ...identifier,
          date,
          marketPrice: 120,
          state: 'CLOSE' as const
        }))
      });
      await createSplit(a.profileId);
      const state = await readState(a.profileId);
      const before = await revision.getRevision(a.userId, 'EUR');
      const unrelated = await revision.getRevision(b.userId, 'EUR');
      const replace = (dates: Date[]) =>
        service.replaceForSplitAdjustment({
          ...identifier,
          generation: state.generation,
          symbolProfileId: a.profileId,
          data: dates.map((date) => ({
            date,
            marketPrice: 50,
            isCarriedForward: false
          }))
        });
      await expect(replace([sameDayLegacy, priorDay])).rejects.toThrow(
        'Invalid'
      );
      await expect(replace([priceDate])).rejects.toThrow('Incomplete');
      expect(await readState(a.profileId)).toEqual(state);
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(before);
      expect(await prisma.marketData.count({ where: identifier })).toBe(3);
      expect(await readPrice(a.symbol)).toBe(100);
      await replace([priorDay, priceDate]);
      expect(await readState(a.profileId)).toEqual({
        generation: state.generation,
        pending: false
      });
      const rows = await prisma.marketData.findMany({
        where: identifier,
        orderBy: { date: 'asc' },
        select: { date: true, marketPrice: true, state: true }
      });
      expect(rows).toEqual(
        [priorDay, priceDate].map((date) => ({
          date,
          marketPrice: 50,
          state: 'CLOSE'
        }))
      );
      expect(await revision.getRevision(a.userId, 'EUR')).not.toBe(before);
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);
      expect(await readPrice(b.symbol)).toBe(100);
    }, 30000);

    it('moves profile and history together and rejects a stale write after an identifier round trip', async () => {
      const a = await fixture();
      const b = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = {
        ...emptyDestination(),
        dataSource: 'FINANCIAL_MODELING_PREP' as const
      };
      const { market, admin } = coordinatedAdmin();
      const fence = await market.captureSplitWriteFence([source]);
      const originallyAbsent = await market.captureSplitWriteFence([target]);
      const before = await revision.getRevision(a.userId, 'EUR');
      const unrelated = await revision.getRevision(b.userId, 'EUR');
      await expect(
        admin.patchAssetProfileData(source, target)
      ).resolves.toEqual(
        expect.objectContaining({ id: a.profileId, symbol: target.symbol })
      );
      const moved = await readState(a.profileId);
      expect(moved.pending).toBe(false);
      expect(await prisma.marketData.count({ where: source })).toBe(0);
      expect(
        await prisma.marketData.findUnique({
          where: { dataSource_symbol_date: { ...target, date: priceDate } }
        })
      ).toEqual(expect.objectContaining({ marketPrice: 100 }));
      expect(
        await prisma.order.count({
          where: { userId: a.userId, symbolProfileId: a.profileId }
        })
      ).toBe(1);
      await expect(
        admin.patchAssetProfileData(target, source)
      ).resolves.toEqual(
        expect.objectContaining({ id: a.profileId, symbol: source.symbol })
      );
      const returned = await readState(a.profileId);
      expect(returned.pending).toBe(false);
      expect(returned.generation).not.toBe(moved.generation);
      const write = jest.fn(async (tx: Prisma.TransactionClient) =>
        writePrice(tx, a.symbol, 999)
      );
      await expect(
        market.withSplitWriteFence({ identifier: source, fence, write })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(write).not.toHaveBeenCalled();
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await prisma.marketData.count({ where: target })).toBe(0);
      const afterRoundTrip = await market.captureSplitWriteFence([target]);
      expect(afterRoundTrip[0].profileId).toBeNull();
      expect(afterRoundTrip[0].seriesGeneration).toEqual(expect.any(String));
      await expect(
        market.withSplitWriteFence({
          identifier: target,
          fence: originallyAbsent,
          write
        })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await revision.getRevision(a.userId, 'EUR')).not.toBe(before);
      expect(await revision.getRevision(b.userId, 'EUR')).toBe(unrelated);
    }, 30000);

    it('preserves profile overrides when converting an unsplit instrument to manual', async () => {
      const a = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = { ...emptyDestination(), dataSource: 'MANUAL' as const };
      const { admin } = coordinatedAdmin();
      await prisma.assetProfileOverrides.create({
        data: {
          symbolProfileId: a.profileId,
          name: 'Qualified override',
          url: 'https://example.invalid'
        }
      });
      const result = await admin.patchAssetProfileData(source, target);
      expect(result).toEqual(
        expect.objectContaining({
          id: a.profileId,
          name: 'Qualified override',
          dataSource: 'MANUAL',
          symbol: target.symbol
        })
      );
      expect(
        await prisma.assetProfileOverrides.count({
          where: { symbolProfileId: a.profileId }
        })
      ).toBe(0);
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toEqual(
        expect.objectContaining({
          name: 'Qualified override',
          url: 'https://example.invalid'
        })
      );
      expect(
        await prisma.marketData.findUnique({
          where: { dataSource_symbol_date: { ...target, date: priceDate } }
        })
      ).toEqual(expect.objectContaining({ marketPrice: 100 }));
      expect(await prisma.marketData.count({ where: source })).toBe(0);
      expect(
        await prisma.order.count({
          where: { userId: a.userId, symbolProfileId: a.profileId }
        })
      ).toBe(1);
    }, 30000);

    it('rolls back identity, history and generation when final profile verification fails', async () => {
      const a = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = emptyDestination();
      const { admin, market, symbolProfiles } = coordinatedAdmin();
      const before = await revision.getRevision(a.userId, 'EUR');
      const seriesBefore = await market.captureSplitWriteFence([
        source,
        target
      ]);
      const spy = jest
        .spyOn(symbolProfiles, 'getSymbolProfiles')
        .mockResolvedValueOnce([]);
      try {
        await expect(
          admin.patchAssetProfileData(source, target)
        ).rejects.toThrow('could not be verified');
      } finally {
        spy.mockRestore();
      }
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toEqual(expect.objectContaining(source));
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await prisma.marketData.count({ where: target })).toBe(0);
      expect(await readState(a.profileId)).toBeUndefined();
      expect(await market.captureSplitWriteFence([source, target])).toEqual(
        expect.arrayContaining(seriesBefore)
      );
      expect(await revision.getRevision(a.userId, 'EUR')).toBe(before);
    }, 30000);

    it('rejects identity changes with pending or recorded splits until an explicit safe migration is possible', async () => {
      const a = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = emptyDestination();
      const { market, admin } = coordinatedAdmin();
      const split = await createSplit(a.profileId);
      let state = await readState(a.profileId);
      const certify = () =>
        market.replaceForSplitAdjustment({
          ...source,
          generation: state.generation,
          symbolProfileId: a.profileId,
          data: [{ date: priceDate, marketPrice: 50, isCarriedForward: false }]
        });
      await expect(
        admin.patchAssetProfileData(source, target)
      ).rejects.toBeInstanceOf(ConflictException);
      await certify();
      await expect(admin.patchAssetProfileData(source, target)).rejects.toThrow(
        'recorded splits'
      );
      await expect(
        admin.patchAssetProfileData(source, { dataSource: 'MANUAL' })
      ).rejects.toThrow('recorded splits');
      await prisma.assetProfileSplit.delete({ where: { id: split.id } });
      state = await readState(a.profileId);
      expect(state.pending).toBe(true);
      await expect(
        admin.patchAssetProfileData(source, target)
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await readPrice(a.symbol)).toBe(50);
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toEqual(expect.objectContaining({ symbol: a.symbol }));
      expect(await prisma.marketData.count({ where: target })).toBe(0);
    }, 30000);

    it('rejects an orphan destination series without moving any source data', async () => {
      const a = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = emptyDestination();
      const { admin } = coordinatedAdmin();
      const date = new Date(priceDate.getTime() - 86400000);
      await prisma.marketData.create({
        data: { ...target, date, marketPrice: 77, state: 'CLOSE' }
      });
      await expect(admin.patchAssetProfileData(source, target)).rejects.toThrow(
        'destination already contains market data'
      );
      expect(await readPrice(a.symbol)).toBe(100);
      expect(await readState(a.profileId)).toBeUndefined();
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toEqual(expect.objectContaining({ symbol: a.symbol }));
      expect(
        await prisma.marketData.findUnique({
          where: { dataSource_symbol_date: { ...target, date } }
        })
      ).toEqual(expect.objectContaining({ marketPrice: 77 }));
    }, 30000);

    it('rechecks the authorized split identity and allows a new mutation of a pending generation', async () => {
      const a = await fixture();
      const source = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const target = emptyDestination();
      const { admin, schedulePendingSplitAdjustments } = coordinatedAdmin();
      await admin.patchAssetProfileData(source, target);
      const split = {
        date: splitDate,
        denominator: 1,
        numerator: 2,
        symbolProfileId: a.profileId
      };
      await expect(
        admin.createSplit({ ...source, ...split })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(schedulePendingSplitAdjustments).not.toHaveBeenCalled();
      expect(
        await prisma.assetProfileSplit.count({
          where: { symbolProfileId: a.profileId }
        })
      ).toBe(0);
      const firstSplit = await admin.createSplit({ ...target, ...split });
      const first = await readState(a.profileId);
      expect(first.pending).toBe(true);
      await admin.createSplit({ ...target, ...split, numerator: 3 });
      const second = await readState(a.profileId);
      expect(second.pending).toBe(true);
      expect(second.generation).not.toBe(first.generation);
      await expect(
        admin.deleteSplit({
          ...source,
          id: firstSplit.id,
          symbolProfileId: a.profileId
        })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await readState(a.profileId)).toEqual(second);
      await admin.deleteSplit({
        ...target,
        id: firstSplit.id,
        symbolProfileId: a.profileId
      });
      expect(
        await prisma.assetProfileSplit.count({
          where: { symbolProfileId: a.profileId }
        })
      ).toBe(0);
      expect((await readState(a.profileId)).generation).not.toBe(
        second.generation
      );
      expect(schedulePendingSplitAdjustments).toHaveBeenCalledTimes(3);
    }, 30000);

    it('preserves prices on refused deletion and atomically removes an unused profile and its history', async () => {
      const a = await fixture();
      const b = await fixture();
      const identifier = { dataSource: 'YAHOO' as const, symbol: a.symbol };
      const { admin, market } = coordinatedAdmin();
      const old = await market.captureSplitWriteFence([identifier]);
      await expect(admin.deleteProfileData(identifier)).rejects.toMatchObject({
        status: 403
      });
      expect(await readPrice(a.symbol)).toBe(100);
      await prisma.order.deleteMany({ where: { userId: a.userId } });
      const capture = market.captureSplitWriteFence.bind(market);
      const spy = jest
        .spyOn(market, 'captureSplitWriteFence')
        .mockImplementationOnce(async (...args) => {
          const basis = await capture(...args);
          await prisma.user.update({
            where: { id: a.userId },
            data: { watchlist: { connect: { id: a.profileId } } }
          });
          return basis;
        });
      try {
        await expect(admin.deleteProfileData(identifier)).rejects.toMatchObject(
          { status: 403 }
        );
      } finally {
        spy.mockRestore();
      }
      expect(await readPrice(a.symbol)).toBe(100);
      await prisma.user.update({
        where: { id: a.userId },
        data: { watchlist: { disconnect: { id: a.profileId } } }
      });
      await admin.deleteProfileData(identifier);
      expect(
        await prisma.symbolProfile.findUnique({ where: { id: a.profileId } })
      ).toBeNull();
      expect(await prisma.marketData.count({ where: identifier })).toBe(0);
      const write = jest.fn(async () => undefined);
      await expect(
        market.withSplitWriteFence({ identifier, fence: old, write })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(write).not.toHaveBeenCalled();
      expect(await readPrice(b.symbol)).toBe(100);
    }, 30000);

    it('fences profile-free series after deletion, empty deletion and a new acquisition without touching another provider', async () => {
      const asset = emptyDestination();
      const other = { ...asset, dataSource: 'MANUAL' as const };
      const { market } = coordinatedAdmin();
      const data = (
        identifier: { dataSource: 'YAHOO' | 'MANUAL'; symbol: string } = asset,
        marketPrice = 42
      ) => ({
        ...identifier,
        date: priceDate,
        marketPrice,
        state: 'CLOSE' as const
      });
      await prisma.marketData.createMany({ data: [data(), data(other, 77)] });
      const old = await market.captureSplitWriteFence([asset, other]);
      expect(old).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...asset,
            profileId: null,
            generation: null,
            seriesGeneration: null
          })
        ])
      );
      expect(await market.deleteMany(asset)).toEqual({ count: 1 });
      const deleted = await market.captureSplitWriteFence([asset]);
      expect(deleted[0]).toMatchObject({
        profileId: null,
        generation: null,
        seriesGeneration: expect.any(String),
        pending: false
      });
      expect(
        await market.updateMany({
          data: [data(), data(other, 88)],
          writeFence: old,
          skipSuperseded: true
        })
      ).toEqual([expect.objectContaining({ ...other, marketPrice: 88 })]);
      expect(await prisma.marketData.count({ where: asset })).toBe(0);
      const countMarkers = async () =>
        (
          await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "PortfolioSnapshotRevision"
        WHERE scope = portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol})
      `
        )[0].count;
      const beforeEmptyDeletion = await countMarkers();
      expect(await market.deleteMany(asset)).toEqual({ count: 0 });
      expect(await countMarkers()).toBe(beforeEmptyDeletion + 1);
      const fresh = await market.captureSplitWriteFence([asset]);
      expect(fresh[0].seriesGeneration).not.toBe(deleted[0].seriesGeneration);
      await expect(
        market.updateMany({ data: [data()], writeFence: deleted })
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        market.replaceForSymbol({ ...asset, data: [data()], writeFence: old })
      ).rejects.toBeInstanceOf(ConflictException);
      const stale = jest.fn(async () => undefined);
      await expect(
        market.withSplitWriteFence({
          identifier: asset,
          fence: old,
          write: stale
        })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(stale).not.toHaveBeenCalled();
      for (const writeFence of [old, deleted]) {
        await expect(
          market.upsertHistoricalData({
            data: [{ ...data(), isCarriedForward: false }],
            writeFence
          })
        ).rejects.toBeInstanceOf(ConflictException);
        expect(await prisma.marketData.count({ where: asset })).toBe(0);
      }

      await market.updateMany({ data: [data(asset, 55)], writeFence: fresh });
      expect(await readPrice(asset.symbol)).toBe(55);

      await market.upsertHistoricalData({
        data: [{ ...data(asset, 56), isCarriedForward: false }],
        writeFence: fresh
      });
      expect(await readPrice(asset.symbol)).toBe(56);
      expect(await prisma.symbolProfile.count({ where: asset })).toBe(0);
      expect((await market.captureSplitWriteFence([other]))[0]).toEqual(
        old.find((item) => item.dataSource === other.dataSource)
      );
    }, 30000);

    it('rolls back the series token, prices and durable revision markers together', async () => {
      const asset = emptyDestination();
      const { market } = coordinatedAdmin();
      // Start with an existing persisted token, to exercise ON CONFLICT as
      // well as the deduplication of a repeated identity in the rotate call.
      await market.deleteMany(asset);
      await prisma.marketData.create({
        data: { ...asset, date: priceDate, marketPrice: 42, state: 'CLOSE' }
      });
      const before = await market.captureSplitWriteFence([asset]);
      expect(before[0].seriesGeneration).toEqual(expect.any(String));
      const markers = async () => prisma.$queryRaw<{ token: string }[]>`
        SELECT token::text FROM "PortfolioSnapshotRevision"
        WHERE scope = portfolio_snapshot_market_scope(${asset.dataSource}, ${asset.symbol}) ORDER BY token
      `;
      const previousMarkers = await markers();
      await expect(
        market.withSplitWriteFence({
          identifier: asset,
          fence: before,
          write: async (tx) => {
            await tx.marketData.deleteMany({ where: asset });
            await market.rotateMarketSeriesBasis(tx, [asset, asset]);
            const [inside] = await market.captureSplitWriteFence([asset], tx);
            expect(inside.seriesGeneration).toEqual(expect.any(String));
            expect(inside.seriesGeneration).not.toBe(
              before[0].seriesGeneration
            );
            throw new Error('forced series rollback');
          }
        })
      ).rejects.toThrow('forced series rollback');
      expect(await market.captureSplitWriteFence([asset])).toEqual(before);
      expect(await markers()).toEqual(previousMarkers);
      expect(await readPrice(asset.symbol)).toBe(42);
      await market.updateMany({
        data: [{ ...asset, date: priceDate, marketPrice: 43, state: 'CLOSE' }],
        writeFence: before
      });
      expect(await readPrice(asset.symbol)).toBe(43);
    }, 30000);

    const queuedGathering = (
      market: MarketDataService,
      provider: { getAssetProfiles?: jest.Mock; getHistoricalRaw?: jest.Mock }
    ) => {
      const jobs: any[] = [];
      const queue = {
        add: jest.fn(async (name, data, opts) => {
          const job = {
            name,
            data: JSON.parse(JSON.stringify(data)),
            opts,
            discard: jest.fn()
          };
          jobs.push(job);
          return job;
        }),
        addBulk: jest.fn(async (batch) =>
          batch.map(({ name, data, opts }) => {
            const job = {
              name,
              data: JSON.parse(JSON.stringify(data)),
              opts,
              discard: jest.fn()
            };
            jobs.push(job);
            return job;
          })
        )
      };
      const profileService = new SymbolProfileService(prisma);
      const gather = new DataGatheringService(
        [],
        queue as never,
        provider as never,
        {} as never,
        market,
        prisma,
        {} as never,
        profileService
      );
      const processor = new DataGatheringProcessor(
        gather,
        provider as never,
        market,
        profileService
      );
      const enqueue = (
        identifier: { dataSource: 'YAHOO'; symbol: string },
        expectedProfileId: string
      ) =>
        gather.addJobToQueue({
          name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
          data: { ...identifier, expectedProfileId },
          opts: { jobId: identifier.symbol }
        });
      return { gather, processor, jobs, enqueue };
    };

    it('rejects queued metadata after deletion and recreation but updates a freshly queued profile', async () => {
      const identifier = emptyDestination();
      const original = await prisma.symbolProfile.create({
        data: { ...identifier, currency: 'EUR', name: 'Original' }
      });
      profiles.push(original.id);
      const { market } = coordinatedAdmin();
      const getAssetProfiles = jest.fn().mockResolvedValue({
        profile: { ...identifier, currency: 'EUR', name: 'Fresh metadata' }
      });
      const { processor, jobs, enqueue } = queuedGathering(market, {
        getAssetProfiles
      });
      await enqueue(identifier, original.id);
      const stale = jobs[0];
      await market.deleteCoordinatedProfileData({
        identifier,
        expectedProfileId: original.id
      });
      const replacement = await prisma.symbolProfile.create({
        data: { ...identifier, currency: 'EUR', name: 'Replacement' }
      });
      profiles.push(replacement.id);
      await processor.gatherAssetProfile(stale);
      expect(stale.discard).toHaveBeenCalledTimes(1);
      expect(getAssetProfiles).not.toHaveBeenCalled();
      expect(
        (
          await prisma.symbolProfile.findUniqueOrThrow({
            where: { id: replacement.id }
          })
        ).name
      ).toBe('Replacement');
      await enqueue(identifier, replacement.id);
      expect(jobs[1].opts.jobId).not.toBe(stale.opts.jobId);
      await processor.gatherAssetProfile(jobs[1]);
      expect(getAssetProfiles).toHaveBeenCalledTimes(1);
      expect(
        (
          await prisma.symbolProfile.findUniqueOrThrow({
            where: { id: replacement.id }
          })
        ).name
      ).toBe('Fresh metadata');
    }, 30000);

    it('cannot recreate metadata or delist a replacement when identity changes during provider IO', async () => {
      const { market } = coordinatedAdmin();
      const other = new PrismaService(
        new ConfigService({
          DATABASE_URL: process.env.DATABASE_URL,
          LOG_LEVELS: '[]'
        })
      );
      await other.$connect();
      try {
        const mutator = new MarketDataService(other, {
          get: () => true
        } as never);
        const first = emptyDestination();
        const firstProfile = await prisma.symbolProfile.create({
          data: { ...first, currency: 'EUR' }
        });
        profiles.push(firstProfile.id);
        const getAssetProfiles = jest.fn().mockImplementationOnce(async () => {
          await mutator.deleteCoordinatedProfileData({
            identifier: first,
            expectedProfileId: firstProfile.id
          });
          return {
            profile: { ...first, currency: 'EUR', name: 'Late metadata' }
          };
        });
        const { processor, jobs, enqueue } = queuedGathering(market, {
          getAssetProfiles
        });
        await enqueue(first, firstProfile.id);
        await processor.gatherAssetProfile(jobs[0]);
        expect(jobs[0].discard).toHaveBeenCalledTimes(1);
        expect(await prisma.symbolProfile.count({ where: first })).toBe(0);
        const second = emptyDestination();
        const secondProfile = await prisma.symbolProfile.create({
          data: { ...second, currency: 'EUR', isActive: true }
        });
        profiles.push(secondProfile.id);
        let replacementId: string;
        getAssetProfiles.mockImplementationOnce(async () => {
          await mutator.deleteCoordinatedProfileData({
            identifier: second,
            expectedProfileId: secondProfile.id
          });
          const replacement = await other.symbolProfile.create({
            data: { ...second, currency: 'EUR', isActive: true }
          });
          replacementId = replacement.id;
          profiles.push(replacement.id);
          throw new AssetProfileDelistedError('Late delisting');
        });
        await enqueue(second, secondProfile.id);
        await processor.gatherAssetProfile(jobs[1]);
        expect(jobs[1].discard).toHaveBeenCalledTimes(1);
        expect(
          (
            await prisma.symbolProfile.findUniqueOrThrow({
              where: { id: replacementId }
            })
          ).isActive
        ).toBe(true);
      } finally {
        await other.$disconnect();
      }
    }, 30000);

    it('rejects stale queued and in-flight profile-free historical jobs after series deletion', async () => {
      const identifier = emptyDestination();
      const { market } = coordinatedAdmin();
      const getHistoricalRaw = jest.fn();
      const { processor, jobs, gather } = queuedGathering(market, {
        getHistoricalRaw
      });
      const queueHistory = () =>
        gather.gatherSymbols({
          dataGatheringItems: [{ ...identifier, date: priceDate }],
          priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
        });
      await queueHistory();
      await market.deleteMany(identifier);
      await processor.gatherHistoricalMarketData(jobs[0]);
      expect(jobs[0].discard).toHaveBeenCalledTimes(1);
      expect(getHistoricalRaw).not.toHaveBeenCalled();
      await queueHistory();
      expect(jobs[1].opts.jobId).not.toBe(jobs[0].opts.jobId);
      getHistoricalRaw.mockImplementationOnce(async () => {
        await market.deleteMany(identifier);
        return {
          [`${identifier.dataSource}-${identifier.symbol}`]: {
            '2026-09-01': { marketPrice: 42 }
          }
        };
      });
      await processor.gatherHistoricalMarketData(jobs[1]);
      expect(jobs[1].discard).toHaveBeenCalledTimes(1);
      expect(await prisma.marketData.count({ where: identifier })).toBe(0);
    }, 30000);

    it('does not recreate a pending row when its profile and splits are cascade-deleted', async () => {
      const a = await fixture();
      await createSplit(a.profileId);
      expect((await readState(a.profileId)).pending).toBe(true);
      await prisma.order.deleteMany({ where: { userId: a.userId } });
      await prisma.symbolProfile.delete({ where: { id: a.profileId } });
      expect(await readState(a.profileId)).toBeUndefined();
      expect(
        await prisma.assetProfileSplit.count({
          where: { symbolProfileId: a.profileId }
        })
      ).toBe(0);
    }, 30000);
  }
);
