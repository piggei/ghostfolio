import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PortfolioSnapshotRevisionService } from '@ghostfolio/api/services/redis-cache/portfolio-snapshot-revision.service';

import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { defer, lastValueFrom } from 'rxjs';

import { PortfolioResponseRevisionInterceptor } from './portfolio-response-revision.interceptor';

const enabled = process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Portfolio response revision with PostgreSQL',
  () => {
    let prisma: PrismaService;
    let writer: PrismaService;
    let interceptor: PortfolioResponseRevisionInterceptor;
    const users: string[] = [];
    const profiles: { id: string; symbol: string }[] = [];
    const response = { performance: { totalInvestment: 100 } };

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
      const config = new ConfigService({
        DATABASE_URL: url.toString(),
        LOG_LEVELS: '[]'
      });
      prisma = new PrismaService(config);
      writer = new PrismaService(config);
      await prisma.$connect();
      await writer.$connect();
      const [identity] = await prisma.$queryRaw<
        { database: string; port: number }[]
      >`SELECT current_database() AS database, inet_server_port() AS port`;
      expect(identity).toEqual({ database: 'cash_test_mwr', port: 5432 });
      interceptor = new PortfolioResponseRevisionInterceptor(
        {
          get: (name: string) =>
            name !== 'ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT'
        } as never,
        prisma,
        new PortfolioSnapshotRevisionService(prisma)
      );
    });

    afterAll(async () => {
      try {
        if (prisma && users.length) {
          await prisma.order.deleteMany({ where: { userId: { in: users } } });
          await prisma.user.deleteMany({ where: { id: { in: users } } });
          for (const { id, symbol } of profiles) {
            await prisma.marketData.deleteMany({
              where: { dataSource: 'YAHOO', symbol }
            });
            await prisma.symbolProfile.delete({ where: { id } });
            await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${`asset:${id}`} OR "scope" = portfolio_snapshot_market_scope('YAHOO', ${symbol})`;
          }
          for (const userId of users) {
            await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE "scope" = ${`user:${userId}`}`;
          }
        }
      } finally {
        await writer?.$disconnect();
        await prisma?.$disconnect();
      }
    });

    const createUser = async () => {
      const id = randomUUID();
      users.push(id);
      await prisma.user.create({
        data: {
          id,
          settings: { create: { settings: { baseCurrency: 'EUR' } } }
        }
      });
      return id;
    };

    const run = (
      userId: string,
      operation: () => Promise<unknown>,
      currency = 'EUR'
    ) => {
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            impersonation: { userId, userSettings: { baseCurrency: currency } }
          })
        })
      } as unknown as ExecutionContext;
      return lastValueFrom(
        interceptor.intercept(context, { handle: () => defer(operation) })
      );
    };

    it('rejects a response when another connection commits a financial mutation during its handler', async () => {
      const userId = await createUser();
      await expect(
        run(userId, async () => {
          await writer.account.create({
            data: {
              currency: 'EUR',
              name: 'Concurrent revision fixture',
              userId
            }
          });
          return response;
        })
      ).rejects.toThrow('Portfolio revision changed during request');
      expect(await prisma.account.count({ where: { userId } })).toBe(1);
      expect(await run(userId, async () => response)).toEqual(response);
    });

    it('preserves a response across an unrelated commit and a rolled-back target mutation', async () => {
      const userId = await createUser();
      const otherId = await createUser();
      expect(
        await run(userId, async () => {
          await writer.account.create({
            data: {
              currency: 'EUR',
              name: 'Unrelated revision fixture',
              userId: otherId
            }
          });
          await expect(
            writer.$transaction(async (tx) => {
              await tx.account.create({
                data: { currency: 'EUR', name: 'Rollback fixture', userId }
              });
              throw new Error('rollback fixture');
            })
          ).rejects.toThrow('rollback fixture');
          return response;
        })
      ).toEqual(response);
      expect(await prisma.account.count({ where: { userId } })).toBe(0);
    });

    it('rejects an obsolete target currency even if the change preceded the first revision read', async () => {
      const userId = await createUser();
      await writer.settings.update({
        where: { userId },
        data: { settings: { baseCurrency: 'GBP' } }
      });
      const operation = jest.fn(async () => response);
      await expect(run(userId, operation)).rejects.toThrow(
        'Portfolio settings changed before request'
      );
      expect(operation).not.toHaveBeenCalled();
      expect(await run(userId, operation, 'GBP')).toEqual(response);
    });

    it('rejects market and split changes during calculation, then blocks pending splits selectively', async () => {
      const userId = await createUser();
      const otherId = await createUser();
      const symbol = `REV-RESPONSE-${randomUUID()}`;
      const profile = await prisma.symbolProfile.create({
        data: { currency: 'EUR', dataSource: 'YAHOO', symbol }
      });
      profiles.push({ id: profile.id, symbol });
      await prisma.order.create({
        data: {
          userId,
          symbolProfileId: profile.id,
          date: new Date('2026-09-01T00:00:00Z'),
          fee: 0,
          quantity: 1,
          unitPrice: 100,
          type: 'BUY'
        }
      });
      await expect(
        run(userId, async () => {
          await writer.marketData.create({
            data: {
              dataSource: 'YAHOO',
              symbol,
              date: new Date('2026-09-01T00:00:00Z'),
              marketPrice: 100
            }
          });
          return response;
        })
      ).rejects.toThrow('Portfolio revision changed during request');
      await expect(
        run(userId, async () => {
          await writer.assetProfileSplit.create({
            data: {
              symbolProfileId: profile.id,
              date: new Date('2026-10-01T00:00:00Z'),
              numerator: 2,
              denominator: 1
            }
          });
          return response;
        })
      ).rejects.toThrow('Portfolio split adjustment pending');
      const operation = jest.fn(async () => response);
      await expect(run(userId, operation)).rejects.toThrow(
        'Portfolio split adjustment pending'
      );
      expect(operation).not.toHaveBeenCalled();
      expect(await run(otherId, operation)).toEqual(response);
    });

    it('shares an exact current FX capture across independent services and rejects it after an FX universe change', async () => {
      const userId = await createUser();
      await writer.account.create({
        data: { userId, currency: 'USD', name: 'FX response fixture' }
      });
      const requestQuotes = jest
        .fn()
        .mockResolvedValue({ 'YAHOO-USDEUR': { marketPrice: 0.5 } });
      const workerQuotes = jest
        .fn()
        .mockResolvedValue({ 'YAHOO-USDEUR': { marketPrice: 0.25 } });
      const createFx = (db: PrismaService, getQuotes: jest.Mock) =>
        new ExchangeRateDataService(
          {
            getDataSourceForExchangeRates: () => DataSource.YAHOO,
            getHistorical: jest.fn().mockResolvedValue({}),
            getQuotes
          } as never,
          {} as never,
          db,
          {} as never
        );
      const requestFx = createFx(prisma, requestQuotes);
      const workerFx = createFx(writer, workerQuotes);
      const fxInterceptor = new PortfolioResponseRevisionInterceptor(
        {
          get: (name: string) => (name === 'CACHE_QUOTES_TTL' ? 60000 : true)
        } as never,
        prisma,
        new PortfolioSnapshotRevisionService(prisma),
        requestFx
      );
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            impersonation: { userId, userSettings: { baseCurrency: 'EUR' } }
          })
        })
      } as unknown as ExecutionContext;
      const runFx = (operation: () => Promise<unknown>) =>
        lastValueFrom(
          fxInterceptor.intercept(context, { handle: () => defer(operation) })
        );
      const scope = { userId, userCurrency: 'EUR' };
      let transported: ReturnType<
        ExchangeRateDataService['getPortfolioResponseFxCapture']
      >;
      const read = async () => {
        const capture = requestFx.getPortfolioResponseFxCapture();
        transported = JSON.parse(JSON.stringify(capture));
        const workerAmount = await workerFx.withCapturedPortfolioResponseRates(
          scope,
          transported,
          async () => workerFx.toCurrency(100, 'USD', 'EUR')
        );
        return [
          requestFx.toCurrency(100, 'USD', 'EUR'),
          workerAmount,
          capture.id
        ];
      };
      const first = await runFx(read);
      expect(first).toEqual([50, 50, expect.any(String)]);
      expect(await runFx(read)).toEqual(first);
      expect(requestQuotes).toHaveBeenCalledTimes(1);
      expect(workerQuotes).not.toHaveBeenCalled();
      await expect(
        runFx(async () => {
          await writer.account.create({
            data: {
              userId,
              currency: 'GBP',
              name: 'Changed FX universe fixture'
            }
          });
          return response;
        })
      ).rejects.toThrow('Portfolio response FX revision changed');
      const operation = jest.fn().mockResolvedValue(response);
      await expect(
        workerFx.withCapturedPortfolioResponseRates(
          scope,
          transported,
          operation
        )
      ).resolves.toBeUndefined();
      expect(operation).not.toHaveBeenCalled();
      expect(requestFx.getPortfolioResponseFxCapture()).toBeUndefined();
      expect(workerFx.getPortfolioResponseFxCapture()).toBeUndefined();
    });
  }
);
