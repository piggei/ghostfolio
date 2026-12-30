import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { DailyCashClassificationReader } from '@ghostfolio/api/app/account-balance/daily-cash-classification-reader.service';
import { DailyCashPersistedReader } from '@ghostfolio/api/app/account-balance/daily-cash-persisted-reader.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';

import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AssetClass, AssetSubClass, DataSource, Type } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { calculatePortfolioMwrDualChart } from './calculator/mwr/portfolio-mwr-dual-chart';
import { DailyNavOrchestratorService } from './daily-nav-orchestrator.service';

const databaseUrl = process.env.CASH_TEST_DATABASE_URL;
const describeDatabase =
  databaseUrl && process.env.MWR_PERSISTENT_BENCHMARK === '1'
    ? describe
    : describe.skip;

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

describeDatabase('Persistent MWR multiyear benchmark', () => {
  let prisma: PrismaService;
  let orchestrator: DailyNavOrchestratorService;
  let cashManagement: CashManagementService;

  const users: string[] = [];
  const symbols: string[] = [];
  const marketDataIds: string[] = [];
  const profileIds: string[] = [];

  const revisionIdentity = (row: {
    scope: string;
    transactionId: string;
    token: string;
  }) => JSON.stringify([row.scope, row.transactionId, row.token]);

  let originalRevisions: Set<string> | undefined;

  beforeAll(async () => {
    const url = new URL(databaseUrl);

    if (
      url.protocol !== 'postgresql:' ||
      url.pathname !== '/cash_test_mwr' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5433'
    ) {
      throw new Error(
        'CASH_TEST_DATABASE_URL must target a local disposable cash_test_ database on port 5433'
      );
    }

    prisma = new PrismaService(
      new ConfigService({
        DATABASE_URL: databaseUrl,
        LOG_LEVELS: '[]'
      })
    );

    await prisma.$connect();

    const result = await prisma.$queryRaw<{ database: string; port: number }[]>`
      SELECT
        current_database() AS database,
        inet_server_port() AS port
    `;

    if (
      result[0]?.database !== url.pathname.slice(1) ||
      Number(result[0]?.port) !== 5432
    ) {
      throw new Error('Unexpected PostgreSQL server or database');
    }

    const dataProviderService = {
      getDataSourceForExchangeRates: jest.fn().mockReturnValue(DataSource.YAHOO)
    } as unknown as DataProviderService;

    const marketDataService = new MarketDataService(prisma);
    const symbolProfileService = new SymbolProfileService(prisma);
    const assetProfileSplitService = new AssetProfileSplitService(prisma);
    const propertyService = new PropertyService(prisma);

    const exchangeRateDataService = new ExchangeRateDataService(
      dataProviderService,
      marketDataService,
      prisma,
      propertyService
    );

    const eventEmitter = new EventEmitter2();

    cashManagement = new CashManagementService(
      eventEmitter,
      prisma,
      exchangeRateDataService
    );

    const activitiesService = new ActivitiesService(
      null,
      null,
      assetProfileSplitService,
      null,
      null,
      dataProviderService,
      eventEmitter,
      exchangeRateDataService,
      marketDataService,
      prisma,
      symbolProfileService,
      null,
      cashManagement
    );

    const classificationReader = new DailyCashClassificationReader(prisma);
    const persistedCashReader = new DailyCashPersistedReader(prisma);

    orchestrator = new DailyNavOrchestratorService(
      activitiesService,
      classificationReader,
      dataProviderService,
      marketDataService,
      persistedCashReader,
      prisma
    );

    originalRevisions = new Set(
      (await prisma.portfolioSnapshotRevision.findMany()).map(revisionIdentity)
    );
  }, 30000);

  afterAll(async () => {
    if (prisma) {
      try {
        if (marketDataIds.length > 0) {
          await prisma.marketData.deleteMany({
            where: { id: { in: marketDataIds } }
          });
        }

        if (symbols.length > 0) {
          await prisma.marketData.deleteMany({
            where: {
              dataSource: DataSource.MANUAL,
              symbol: { in: symbols }
            }
          });
        }

        if (users.length > 0) {
          await prisma.cashEvent.deleteMany({
            where: { userId: { in: users } }
          });

          await prisma.user.deleteMany({
            where: { id: { in: users } }
          });
        }
        if (originalRevisions) {
          const baseline = originalRevisions;

          await prisma.$transaction(
            async (transaction) => {
              const marketScopes = await transaction.$queryRaw<
                { scope: string }[]
              >`
              SELECT DISTINCT scope
              FROM "PortfolioSnapshotRevision"
              WHERE scope = portfolio_snapshot_market_scope(
                'YAHOO', 'USDEUR'
              )
            `;

              const ownedScopes = new Set([
                ...users.map((id) => `user:${id}`),
                ...profileIds.map((id) => `asset:${id}`),
                ...marketScopes.map(({ scope }) => scope)
              ]);

              const rows =
                await transaction.portfolioSnapshotRevision.findMany();

              for (const row of rows) {
                if (baseline.has(revisionIdentity(row))) {
                  continue;
                }

                if (row.scope.startsWith('market:')) {
                  const [source, symbol] = JSON.parse(
                    row.scope.slice('market:'.length)
                  );

                  if (source === 'MANUAL' && symbols.includes(symbol)) {
                    ownedScopes.add(row.scope);
                  }
                }
              }

              const current = new Set(rows.map(revisionIdentity));

              for (const identity of baseline) {
                if (!current.has(identity)) {
                  throw new Error('Pre-existing benchmark revision changed');
                }
              }

              const additions = rows.filter(
                (row) => !baseline.has(revisionIdentity(row))
              );

              if (additions.some((row) => !ownedScopes.has(row.scope))) {
                throw new Error(
                  'Unexpected revision outside benchmark fixtures'
                );
              }

              for (let offset = 0; offset < additions.length; offset += 200) {
                const batch = additions.slice(offset, offset + 200);

                const removed =
                  await transaction.portfolioSnapshotRevision.deleteMany({
                    where: {
                      OR: batch.map(({ scope, transactionId, token }) => ({
                        scope,
                        transactionId,
                        token
                      }))
                    }
                  });

                if (removed.count !== batch.length) {
                  throw new Error('Benchmark revision cleanup count mismatch');
                }
              }

              const retained = new Set(
                (await transaction.portfolioSnapshotRevision.findMany()).map(
                  revisionIdentity
                )
              );

              if (
                retained.size !== baseline.size ||
                [...baseline].some((identity) => !retained.has(identity))
              ) {
                throw new Error('Benchmark revision baseline not restored');
              }
            },
            {
              isolationLevel: 'Serializable',
              timeout: 30000
            }
          );
        }
      } finally {
        await prisma.$disconnect();
      }
    }
  }, 60000);

  function civilDate(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  function addDays(date: string, offset: number): string {
    const result = day(date);

    result.setUTCDate(result.getUTCDate() + offset);

    return civilDate(result);
  }

  function annualIntervals(
    startDate: string,
    endDate: string
  ): [string, string][] {
    const result: [string, string][] = [];

    let start = startDate;

    while (start <= endDate) {
      const yearEnd = `${start.slice(0, 4)}-12-31`;

      const end = yearEnd < endDate ? yearEnd : endDate;

      result.push([start, end]);

      start = addDays(end, 1);
    }

    return result;
  }

  function chartDates(dates: string[]): string[] {
    const count = Math.min(365, dates.length);

    if (count <= 1) {
      return dates;
    }

    return Array.from(
      { length: count },
      (_, index) =>
        dates[Math.floor((index * (dates.length - 1)) / (count - 1))]
    );
  }

  function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);

    return sorted.length % 2 === 0
      ? (sorted[middle - 1] + sorted[middle]) / 2
      : sorted[middle];
  }

  it.each([1, 5, 10, 20])(
    'benchmarks %i years of persisted multiyear performance',
    async (years) => {
      const userId = randomUUID();

      users.push(userId);

      const firstYear = 2025 - years + 1;

      const startDate = `${firstYear}-01-01`;
      const baselineDate = addDays(startDate, -1);
      const endDate = '2025-12-31';

      const setupStart = performance.now();

      await prisma.user.create({
        data: { id: userId }
      });

      const dates: string[] = [];

      for (let date = baselineDate; date <= endDate; date = addDays(date, 1)) {
        dates.push(date);
      }

      // Never overwrite existing FX observations.
      const existingFx = await prisma.marketData.count({
        where: {
          dataSource: DataSource.YAHOO,
          symbol: 'USDEUR',
          date: {
            gte: day(baselineDate),
            lte: day(endDate)
          }
        }
      });

      expect(existingFx).toBe(0);

      const fxRows = dates.map((date, index) => {
        const id = randomUUID();

        marketDataIds.push(id);

        return {
          id,
          dataSource: DataSource.YAHOO,
          symbol: 'USDEUR',
          date: day(date),
          marketPrice: (85 + (Math.floor(index / 90) % 20)) / 100,
          state: 'CLOSE' as const,
          isCarriedForward: false
        };
      });

      for (let offset = 0; offset < fxRows.length; offset += 1000) {
        await prisma.marketData.createMany({
          data: fxRows.slice(offset, offset + 1000)
        });
      }

      // Both accounts are genuinely managed cash accounts.
      for (const currency of ['EUR', 'USD']) {
        const symbol = `GF_MWR_${currency}_${randomUUID()}`;

        symbols.push(symbol);

        const account = await prisma.account.create({
          data: {
            userId,
            currency,
            name: `MWR benchmark ${currency}`
          }
        });

        await cashManagement.open({
          userId,
          accountId: account.id,
          date: baselineDate,
          balance: '50000'
        });

        const profile = await prisma.symbolProfile.create({
          data: {
            userId,
            dataSource: DataSource.MANUAL,
            symbol,
            name: `MWR benchmark security ${currency}`,
            currency,
            assetClass: AssetClass.EQUITY,
            assetSubClass: AssetSubClass.STOCK
          }
        });

        profileIds.push(profile.id);

        const price = (date: string) => {
          const index = Math.round(
            (day(date).getTime() - day(baselineDate).getTime()) / 86400000
          );

          return 100 + Math.floor(index / 30);
        };

        const quotes = dates.map((date) => ({
          dataSource: DataSource.MANUAL,
          symbol,
          date: day(date),
          marketPrice: price(date),
          state: 'CLOSE' as const
        }));

        for (let offset = 0; offset < quotes.length; offset += 1000) {
          await prisma.marketData.createMany({
            data: quotes.slice(offset, offset + 1000)
          });
        }

        async function trade(date: string, type: Type, quantity: number) {
          await prisma.$transaction(async (transaction) => {
            const order = await transaction.order.create({
              data: {
                userId,
                accountId: account.id,
                accountUserId: userId,
                symbolProfileId: profile.id,
                date: new Date(`${date}T12:00:00.000Z`),
                type,
                quantity,
                unitPrice: price(date),
                fee: 0,
                tax: 0,
                currency
              },
              include: {
                SymbolProfile: {
                  select: { currency: true }
                }
              }
            });

            await cashManagement.synchronizeOrder(transaction, order, {
              enabled: true
            });
          });
        }

        await trade(startDate, Type.BUY, 20);

        for (let year = firstYear; year <= 2025; year++) {
          for (let month = 1; month <= 12; month++) {
            const date = `${year}-${String(month).padStart(2, '0')}-15`;

            const current = await cashManagement.get({
              userId,
              accountId: account.id
            });

            await cashManagement.createEvent({
              userId,
              accountId: account.id,
              expectedRevision: current.revision,
              event: {
                date,
                type: 'MOVEMENT',
                amount: month % 4 === 0 ? '-100' : '250',
                economicClassification: 'EXTERNAL_CAPITAL'
              }
            });

            if (month === 3) {
              await trade(`${year}-03-20`, Type.BUY, 2);
            }

            if (month === 9) {
              await trade(`${year}-09-20`, Type.SELL, 1);
            }
          }
        }
      }

      const setupElapsed = performance.now() - setupStart;

      const request = {
        userId,
        startDate,
        endDate,
        baseCurrency: 'EUR',
        includeCurrencyData: true
      };

      const intervals: [string, string][] = [
        [startDate, endDate],
        ...annualIntervals(startDate, endDate)
      ];

      const acquisition = jest.spyOn(orchestrator, 'acquireSnapshot');

      try {
        async function independent() {
          const results = [];

          for (const [start, end] of intervals) {
            results.push(
              await orchestrator.calculateFinancialPerformance({
                ...request,
                startDate: start,
                endDate: end
              })
            );
          }

          return results;
        }

        async function shared() {
          const session = await orchestrator.createFinancialSession(request);

          return intervals.map(([start, end]) => session.calculate(start, end));
        }

        type FinancialResults = Awaited<ReturnType<typeof independent>>;

        async function measure(
          run: () => Promise<FinancialResults>,
          expectedAcquisitions: number
        ) {
          acquisition.mockClear();

          const start = performance.now();
          const result = await run();
          const elapsed = performance.now() - start;

          expect(acquisition).toHaveBeenCalledTimes(expectedAcquisitions);

          return { result, elapsed };
        }

        const independentTimes: number[] = [];
        const sharedTimes: number[] = [];

        let reference: FinancialResults | undefined;

        // Alternate execution order to reduce systematic bias.
        for (let repeat = 0; repeat < 3; repeat++) {
          let before;
          let after;

          if (repeat % 2 === 0) {
            before = await measure(independent, intervals.length);

            after = await measure(shared, 1);
          } else {
            after = await measure(shared, 1);

            before = await measure(independent, intervals.length);
          }

          expect(after.result).toEqual(before.result);

          independentTimes.push(before.elapsed);
          sharedTimes.push(after.elapsed);

          reference = after.result;
        }

        if (!reference) {
          throw new Error('Missing benchmark result');
        }

        for (const financial of reference) {
          expect(financial.mwrPerimeter.status).toBe('CERTIFIED');

          expect(financial.baselineNav.status).toBe('available');

          expect(
            financial.performance.days.every(
              ({ nav }) => nav.status === 'available'
            )
          ).toBe(true);

          expect(
            financial.externalFlows.every(
              ({ externalNetFlows }) => externalNetFlows !== null
            )
          ).toBe(true);
        }

        const cumulative = reference[0];

        const selectedDates = chartDates(
          cumulative.performance.days.map(({ date }) => date)
        );

        const chartStart = performance.now();

        const chart = calculatePortfolioMwrDualChart(cumulative, selectedDates);

        const chartElapsed = performance.now() - chartStart;

        if (chart.status !== 'HANDLED') {
          throw new Error('Unexpected legacy benchmark');
        }

        expect(chart.points).toHaveLength(selectedDates.length);

        for (const point of chart.points) {
          expect(point.withCurrencyEffect).not.toBeNull();
          expect(point.withoutCurrencyEffect).not.toBeNull();
        }

        const annualStart = performance.now();

        const annualReturns = reference
          .slice(1)
          .map((financial) =>
            calculatePortfolioMwrDualChart(financial, [
              financial.performance.endDate
            ])
          );

        const annualElapsed = performance.now() - annualStart;

        for (const annual of annualReturns) {
          if (annual.status !== 'HANDLED') {
            throw new Error('Unexpected annual legacy result');
          }

          expect(annual.points[0].withCurrencyEffect).not.toBeNull();

          expect(annual.points[0].withoutCurrencyEffect).not.toBeNull();
        }

        const before = median(independentTimes);
        const after = median(sharedTimes);

        const memory = process.memoryUsage();

        console.info(
          'MWR_PERSISTENT_BENCHMARK ' +
            JSON.stringify({
              years,
              days: cumulative.performance.days.length,
              chartPoints: selectedDates.length,
              acquisitionsBefore: intervals.length,
              acquisitionsAfter: 1,
              independentMs: before,
              sharedMs: after,
              speedup: before / after,
              chartMs: chartElapsed,
              annualMwrMs: annualElapsed,
              setupMs: setupElapsed,
              heapMiB: memory.heapUsed / 1048576,
              rssMiB: memory.rss / 1048576,
              equivalent: true
            })
        );
      } finally {
        acquisition.mockRestore();

        // Remove only FX observations owned by this fixture.
        // This allows the next duration to reuse the dates.
        const ids = fxRows.map(({ id }) => id);

        for (let offset = 0; offset < ids.length; offset += 1000) {
          await prisma.marketData.deleteMany({
            where: {
              id: {
                in: ids.slice(offset, offset + 1000)
              }
            }
          });
        }
      }
    },
    900000
  );
});
