import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { RedisCacheModule } from '@ghostfolio/api/services/redis-cache/redis-cache.module';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';

import { Controller, Get, INestApplication, Param } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { AppController } from './app.controller';

@Controller('cash')
class CashProbeController {
  constructor(private readonly accountService: AccountService) {}

  @Get(':userId')
  public async getCash(@Param('userId') userId: string) {
    return this.accountService.getCashDetails({ currency: 'USD', userId });
  }
}

const enabled = process.env.FX_BOOTSTRAP_HTTP_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'FX bootstrap with HTTP, PostgreSQL and Redis',
  () => {
    it('serves same-currency requests during bootstrap and recovers foreign cash on periodic refresh', async () => {
      const url = new URL(process.env.DATABASE_URL);
      if (
        url.protocol !== 'postgresql:' ||
        url.hostname !== '127.0.0.1' ||
        url.port !== '5433' ||
        url.pathname !== '/cash_test_fx_bootstrap' ||
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '6380' ||
        process.env.REDIS_DB !== '2' ||
        process.env.GHOSTFOLIO_NG !== 'true'
      ) {
        throw new Error('Isolated FX bootstrap PostgreSQL and Redis required');
      }

      let failInitialLoad!: (error: Error) => void;
      const initialLoad = new Promise<never>((_, reject) => {
        failInitialLoad = reject;
      });
      let quoteRequested!: () => void;
      const waitingForQuote = new Promise<void>((resolve) => {
        quoteRequested = resolve;
      });
      const quoteKey = `fx-bootstrap-test:${randomUUID()}`;
      const userIds = [randomUUID(), randomUUID()];
      let cache: RedisCacheService;
      let prisma: PrismaService;
      let app: INestApplication;
      let bootstrap: Promise<void>;
      try {
        const module = await Test.createTestingModule({
          imports: [ConfigurationModule, PrismaModule, RedisCacheModule],
          controllers: [AppController, CashProbeController],
          providers: [
            {
              provide: ExchangeRateDataService,
              inject: [PrismaService, RedisCacheService, ConfigurationService],
              useFactory: (
                db: PrismaService,
                redis: RedisCacheService,
                config: ConfigurationService
              ) =>
                new ExchangeRateDataService(
                  {
                    getDataSourceForExchangeRates: () => DataSource.MANUAL,
                    getHistorical: jest.fn().mockResolvedValue({}),
                    getQuotes: jest
                      .fn()
                      .mockImplementationOnce(() => {
                        quoteRequested();
                        return initialLoad;
                      })
                      .mockImplementation(async () => {
                        const marketPrice = await redis.get(quoteKey);
                        if (marketPrice === undefined) {
                          throw new Error('Fixture quote is unavailable');
                        }
                        return {
                          'MANUAL-USDEUR': { marketPrice: Number(marketPrice) }
                        };
                      })
                  } as never,
                  {} as never,
                  db,
                  { getByKey: async () => [] } as never,
                  config
                )
            },
            {
              provide: AccountService,
              inject: [PrismaService, ExchangeRateDataService],
              useFactory: (db: PrismaService, fx: ExchangeRateDataService) =>
                new AccountService(
                  {} as never,
                  {} as never,
                  fx,
                  db,
                  {} as never
                )
            }
          ]
        }).compile();

        app = module.createNestApplication({ logger: false });
        prisma = module.get(PrismaService);
        cache = module.get(RedisCacheService);
        const fx = module.get(ExchangeRateDataService);
        expect(await cache.isHealthy()).toBe(true);
        for (const [index, userId] of userIds.entries()) {
          await prisma.user.create({ data: { id: userId } });
          await prisma.account.create({
            data: {
              balances: { create: { value: 100 } },
              currency: index === 0 ? 'EUR' : 'USD',
              name: 'FX bootstrap fixture',
              userId
            }
          });
        }
        const initialize = fx.initialize.bind(fx);
        jest.spyOn(fx, 'initialize').mockImplementation(() => {
          bootstrap = initialize();
          return bootstrap;
        });

        await app.listen(0, '127.0.0.1');
        await waitingForQuote;
        const baseUrl = await app.getUrl();
        const getCash = (userId: string) => fetch(`${baseUrl}/cash/${userId}`);
        const expectForeignUnavailable = async () => {
          const response = await getCash(userIds[0]);
          expect(response.status).toBe(503);
          await expect(response.json()).resolves.toMatchObject({
            reason: 'FX_NOT_READY'
          });
        };
        await expectForeignUnavailable();
        const native = await getCash(userIds[1]);
        expect(native.status).toBe(200);
        await expect(native.json()).resolves.toMatchObject({
          balanceInBaseCurrency: 100
        });

        failInitialLoad(new Error('Synthetic first FX load failure'));
        await expect(bootstrap).rejects.toThrow(
          'Synthetic first FX load failure'
        );
        await expectForeignUnavailable();
        await cache.set(quoteKey, '0.8', 60000);
        await fx.loadCurrencies();
        const recovered = await getCash(userIds[0]);
        expect(recovered.status).toBe(200);
        await expect(recovered.json()).resolves.toMatchObject({
          balanceInBaseCurrency: 125
        });
        expect(fx.initialize).toHaveBeenCalledTimes(1);

        await cache.removeIfExists(quoteKey);
        await expect(fx.loadCurrencies()).rejects.toThrow(
          'Fixture quote is unavailable'
        );
        const afterFailure = await getCash(userIds[0]);
        expect(afterFailure.status).toBe(200);
        await expect(afterFailure.json()).resolves.toMatchObject({
          balanceInBaseCurrency: 125
        });
      } finally {
        if (bootstrap) {
          failInitialLoad(new Error('Closing FX bootstrap fixture'));
          await bootstrap.catch(() => undefined);
        }
        await cache?.removeIfExists(quoteKey);
        if (prisma) {
          await prisma.account.deleteMany({
            where: { userId: { in: userIds } }
          });
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
        await app?.close();
      }
    }, 30000);
  }
);
