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
import { calculateMwrFromDailyNav } from './calculator/mwr/portfolio-mwr-nav-adapter';
import { DailyNavOrchestratorService } from './daily-nav-orchestrator.service';

const databaseUrl = process.env.CASH_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

describeDatabase('Daily NAV orchestrator (PostgreSQL)', () => {
  let prisma: PrismaService;
  let orchestrator: DailyNavOrchestratorService;
  let cashManagement: CashManagementService;

  async function verifySessionEquivalence(
    userId: string,
    startDate: string,
    endDate: string
  ) {
    const request = {
      userId,
      startDate,
      endDate,
      baseCurrency: 'EUR',
      includeCurrencyData: true
    };

    const intervals = [
      [startDate, endDate],
      [startDate, startDate],
      [endDate, endDate]
    ] as const;

    const acquisition = jest.spyOn(orchestrator, 'acquireSnapshot');

    try {
      const independentStart = performance.now();

      const independent = [];

      for (const [start, end] of intervals) {
        independent.push(
          await orchestrator.calculateFinancialPerformance({
            ...request,
            startDate: start,
            endDate: end
          })
        );
      }

      const independentElapsed = performance.now() - independentStart;

      expect(acquisition).toHaveBeenCalledTimes(3);

      acquisition.mockClear();

      const sharedStart = performance.now();

      const session = await orchestrator.createFinancialSession(request);

      const shared = intervals.map(([start, end]) =>
        session.calculate(start, end)
      );

      const sharedElapsed = performance.now() - sharedStart;

      expect(acquisition).toHaveBeenCalledTimes(1);

      expect(shared).toEqual(independent);

      expect(shared[0].baselineNav.status).toBe('available');

      expect(
        shared[0].performance.days.every(
          ({ nav }) => nav.status === 'available'
        )
      ).toBe(true);

      expect(shared[1].currencyData?.referenceDate).not.toBe(
        shared[2].currencyData?.referenceDate
      );

      expect(session.calculate(startDate, startDate)).toEqual(shared[1]);

      expect(acquisition).toHaveBeenCalledTimes(1);

      console.info(
        `Persistent MWR session: ${startDate} to ${endDate}; ` +
          `independent=${independentElapsed.toFixed(2)} ms; ` +
          `shared=${sharedElapsed.toFixed(2)} ms; ` +
          `acquisitions=3->1`
      );
    } finally {
      acquisition.mockRestore();
    }
  }

  const users: string[] = [];
  const symbols: string[] = [];
  const marketDataIds: string[] = [];

  beforeAll(async () => {
    const url = new URL(databaseUrl);

    if (
      url.protocol !== 'postgresql:' ||
      !url.pathname.startsWith('/cash_test_') ||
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
  }, 30000);

  afterEach(async () => {
    if (prisma && marketDataIds.length > 0) {
      await prisma.marketData.deleteMany({
        where: { id: { in: marketDataIds } }
      });

      marketDataIds.length = 0;
    }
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
      } finally {
        await prisma.$disconnect();
      }
    }
  }, 30000);

  it.each([
    {
      currency: 'EUR',
      incoming: '180',
      rate: 1,
      closing: '1992',
      adjustment: '0'
    },
    {
      currency: 'USD',
      incoming: '200',
      rate: 0.95,
      closing: '1952.15',
      adjustment: '-10'
    }
  ])(
    'qualifies persisted fee-bearing transfer in $currency',
    async ({ currency, incoming, rate, closing, adjustment }) => {
      const userId = randomUUID();
      users.push(userId);
      const baselineDate = '2026-09-01';
      const startDate = '2026-09-02';
      const endDate = '2026-09-03';
      const dates = [baselineDate, startDate, endDate];
      await prisma.user.create({ data: { id: userId } });
      if (currency === 'USD') {
        expect(
          await prisma.marketData.count({
            where: {
              dataSource: DataSource.YAHOO,
              symbol: { in: ['USDEUR', 'EURUSD'] },
              date: { in: dates.map(day) }
            }
          })
        ).toBe(0);
        for (const date of dates) {
          const quote = await prisma.marketData.create({
            data: {
              dataSource: DataSource.YAHOO,
              symbol: 'USDEUR',
              date: day(date),
              marketPrice: date === baselineDate ? 0.9 : rate,
              state: 'CLOSE',
              isCarriedForward: false
            }
          });
          marketDataIds.push(quote.id);
        }
      }
      const from = await prisma.account.create({
        data: { userId, name: 'Fee source', currency: 'EUR' }
      });
      const to = await prisma.account.create({
        data: { userId, name: 'Fee destination', currency }
      });
      const transferId = randomUUID();
      for (const [account, other, amount, counterAmount, fee] of [
        [from, to, '-180', incoming, '5'],
        [to, from, incoming, '-180', '3']
      ] as const) {
        await cashManagement.open({
          userId,
          accountId: account.id,
          date: baselineDate,
          balance: '1000'
        });
        const state = await cashManagement.get({
          userId,
          accountId: account.id
        });
        await cashManagement.createEvent({
          userId,
          accountId: account.id,
          expectedRevision: state.revision,
          event: {
            date: startDate,
            type: 'MOVEMENT',
            amount,
            fee,
            economicClassification: 'EXTERNAL_CAPITAL'
          }
        });
        const updated = await prisma.cashEvent.updateMany({
          where: { userId, accountId: account.id, date: day(startDate) },
          data: {
            transferId,
            economicClassification: null,
            transferCounterpartyAccountId: other.id,
            transferCounterpartyMode: 'CASH',
            transferCounterpartyAmount: counterAmount,
            transferCounterpartyCurrency: other.currency
          }
        });
        expect(updated.count).toBe(1);
      }
      const request = {
        userId,
        startDate,
        endDate,
        baseCurrency: 'EUR',
        includeCurrencyData: true,
        maxAgeDays: 0
      };
      const result = await orchestrator.calculateFinancialPerformance(request);
      const opening = currency === 'USD' ? '1900' : '2000';
      expect(result.baselineNav).toMatchObject({
        status: 'available',
        nav: opening
      });
      expect(result.externalFlows).toEqual(
        dates.slice(1).map((date) => ({ date, externalNetFlows: '0' }))
      );
      expect(result.performance.days.at(-1)?.nav).toMatchObject({
        status: 'available',
        nav: closing
      });
      expect(result.performance.days[0].pnl).toMatchObject({
        status: 'available',
        dailyPnl: currency === 'USD' ? '52.15' : '-8'
      });
      expect(result.performance.days[1].pnl).toMatchObject({
        status: 'available',
        dailyPnl: '0'
      });
      expect(
        result.currencyData?.days.find(({ date }) => date === startDate)
          ?.fxAdjustment
      ).toBe(adjustment);
      const mwr = calculateMwrFromDailyNav(result);
      expect(mwr.status).toBe('CALCULATED');
      if (mwr.status === 'CALCULATED')
        expect(mwr.periodReturn).toBeCloseTo(
          Number(closing) / Number(opening) - 1,
          10
        );
      if (currency === 'EUR') {
        for (const scope of [
          { accountIds: [from.id], closing: '815', flow: '-180', pnl: '-5' },
          { accountIds: [to.id], closing: '1177', flow: '180', pnl: '-3' }
        ]) {
          const scopedRequest = { ...request, accountIds: scope.accountIds };
          const scoped =
            await orchestrator.calculateFinancialPerformance(scopedRequest);
          expect(scoped.baselineNav).toMatchObject({
            status: 'available',
            nav: '1000'
          });
          expect(scoped.performance.days.at(-1)?.nav).toMatchObject({
            status: 'available',
            nav: scope.closing
          });
          expect(scoped.externalFlows).toEqual([
            { date: startDate, externalNetFlows: scope.flow },
            { date: endDate, externalNetFlows: '0' }
          ]);
          expect(scoped.performance.days[0].pnl).toMatchObject({
            status: 'available',
            dailyPnl: scope.pnl
          });
          expect(calculateMwrFromDailyNav(scoped).status).toBe('CALCULATED');
          const scopedSession =
            await orchestrator.createFinancialSession(scopedRequest);
          expect(scopedSession.calculate(startDate, endDate)).toEqual(scoped);
        }
      }

      const session = await orchestrator.createFinancialSession(request);
      expect(session.calculate(startDate, endDate)).toEqual(result);
      for (const date of [startDate, endDate])
        expect(session.calculate(date, date)).toEqual(
          await orchestrator.calculateFinancialPerformance({
            ...request,
            startDate: date,
            endDate: date
          })
        );
    },
    30000
  );

  it.each([
    { incoming: '200', finalRate: 0.9, missing: false, closing: '1900' },
    { incoming: '190', finalRate: 0.9, missing: false, closing: '1891' },
    { incoming: '200', finalRate: 0.95, missing: false, closing: '1960' },
    { incoming: '200', finalRate: 0.9, missing: true, closing: null }
  ])(
    'qualifies persisted FX transfer (incoming=$incoming, rate=$finalRate, missing=$missing)',
    async ({ incoming, finalRate, missing, closing }) => {
      const userId = randomUUID();
      const baselineDate = '2026-09-01';
      const startDate = '2026-09-02';
      const endDate = '2026-09-03';
      users.push(userId);
      await prisma.user.create({ data: { id: userId } });
      const dates = [baselineDate, startDate, endDate];
      expect(
        await prisma.marketData.count({
          where: {
            dataSource: DataSource.YAHOO,
            symbol: { in: ['USDEUR', 'EURUSD'] },
            date: { in: dates.map(day) }
          }
        })
      ).toBe(0);
      for (const date of dates) {
        if (missing && date === endDate) continue;
        const quote = await prisma.marketData.create({
          data: {
            dataSource: DataSource.YAHOO,
            symbol: 'USDEUR',
            date: day(date),
            marketPrice: date === endDate ? finalRate : 0.9,
            state: 'CLOSE',
            isCarriedForward: false
          }
        });
        marketDataIds.push(quote.id);
      }
      const from = await prisma.account.create({
        data: { userId, name: 'FX source', currency: 'EUR' }
      });
      const to = await prisma.account.create({
        data: { userId, name: 'FX destination', currency: 'USD' }
      });
      const transferId = randomUUID();
      for (const [account, other, amount, counterAmount] of [
        [from, to, '-180', incoming],
        [to, from, incoming, '-180']
      ] as const) {
        await cashManagement.open({
          userId,
          accountId: account.id,
          date: baselineDate,
          balance: '1000'
        });
        const state = await cashManagement.get({
          userId,
          accountId: account.id
        });
        await cashManagement.createEvent({
          userId,
          accountId: account.id,
          expectedRevision: state.revision,
          event: {
            date: startDate,
            type: 'MOVEMENT',
            amount,
            economicClassification: 'EXTERNAL_CAPITAL'
          }
        });
        const updated = await prisma.cashEvent.updateMany({
          where: { userId, accountId: account.id, date: day(startDate) },
          data: {
            transferId,
            economicClassification: null,
            transferCounterpartyAccountId: other.id,
            transferCounterpartyMode: 'CASH',
            transferCounterpartyAmount: counterAmount,
            transferCounterpartyCurrency: other.currency
          }
        });
        expect(updated.count).toBe(1);
      }
      const request = {
        userId,
        startDate,
        endDate,
        baseCurrency: 'EUR',
        includeCurrencyData: true,
        maxAgeDays: 0
      };
      const result = await orchestrator.calculateFinancialPerformance(request);
      expect(result.baselineNav).toMatchObject({
        status: 'available',
        nav: '1900'
      });
      expect(result.externalFlows).toEqual(
        dates.slice(1).map((date) => ({ date, externalNetFlows: '0' }))
      );
      const mwr = calculateMwrFromDailyNav(result);
      if (closing === null) {
        expect(result.performance.days.at(-1)?.nav.status).toBe('unavailable');
        expect(mwr.status).not.toBe('CALCULATED');
      } else {
        expect(result.performance.days.at(-1)?.nav).toMatchObject({
          status: 'available',
          nav: closing
        });
        expect(mwr.status).toBe('CALCULATED');
        if (mwr.status === 'CALCULATED')
          expect(mwr.periodReturn).toBeCloseTo(Number(closing) / 1900 - 1, 10);
      }
      expect(
        result.currencyData?.days.find(({ date }) => date === startDate)
          ?.fxAdjustment
      ).toBe('0');
      const session = await orchestrator.createFinancialSession(request);
      expect(session.calculate(startDate, endDate)).toEqual(result);
      for (const date of [startDate, endDate]) {
        expect(session.calculate(date, date)).toEqual(
          await orchestrator.calculateFinancialPerformance({
            ...request,
            startDate: date,
            endDate: date
          })
        );
      }
    },
    30000
  );

  it('qualifies public managed cash transfer', async () => {
    const userId = randomUUID();
    users.push(userId);
    const now = new Date();
    const startDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
    const baselineDate = new Date(day(startDate).getTime() - 86400000)
      .toISOString()
      .slice(0, 10);
    await prisma.user.create({ data: { id: userId } });
    const from = await prisma.account.create({
      data: { userId, name: 'Public source', currency: 'EUR' }
    });
    const to = await prisma.account.create({
      data: { userId, name: 'Public destination', currency: 'EUR' }
    });
    await cashManagement.open({
      userId,
      accountId: from.id,
      date: baselineDate,
      balance: '1000'
    });
    await cashManagement.open({
      userId,
      accountId: to.id,
      date: baselineDate,
      balance: '500'
    });
    await cashManagement.transfer({
      userId,
      accountIdFrom: from.id,
      accountIdTo: to.id,
      balance: 400
    });
    const events = await prisma.cashEvent.findMany({
      where: { userId, transferId: { not: null } }
    });
    expect(events).toHaveLength(2);
    const outgoing = events.find(({ accountId }) => accountId === from.id);
    const incoming = events.find(({ accountId }) => accountId === to.id);
    expect(outgoing?.transferId).toBeTruthy();
    expect(incoming?.transferId).toBe(outgoing?.transferId);
    expect(outgoing?.value.toFixed()).toBe('-400');
    expect(incoming?.value.toFixed()).toBe('400');
    expect(outgoing?.transferCounterpartyAccountId).toBe(to.id);
    expect(incoming?.transferCounterpartyAccountId).toBe(from.id);
    expect(
      events.every(
        ({ date, fee }) =>
          date.toISOString().slice(0, 10) === startDate && fee.eq(0)
      )
    ).toBe(true);
    for (const scope of [
      {
        accountIds: [from.id, to.id],
        opening: '1500',
        closing: '1500',
        flow: '0'
      },
      { accountIds: [from.id], opening: '1000', closing: '600', flow: '-400' },
      { accountIds: [to.id], opening: '500', closing: '900', flow: '400' }
    ]) {
      const request = {
        userId,
        accountIds: scope.accountIds,
        startDate,
        endDate: startDate,
        baseCurrency: 'EUR',
        includeCurrencyData: true
      };
      const result = await orchestrator.calculateFinancialPerformance(request);
      expect(result.baselineNav).toMatchObject({
        status: 'available',
        nav: scope.opening
      });
      expect(result.performance.days[0].nav).toMatchObject({
        status: 'available',
        nav: scope.closing
      });
      expect(result.performance.days[0].pnl).toMatchObject({
        status: 'available',
        dailyPnl: '0'
      });
      expect(result.externalFlows).toEqual([
        { date: startDate, externalNetFlows: scope.flow }
      ]);
      const mwr = calculateMwrFromDailyNav(result);
      expect(mwr.status).toBe('CALCULATED');
      if (mwr.status === 'CALCULATED')
        expect(mwr.periodReturn).toBeCloseTo(0, 10);
      const session = await orchestrator.createFinancialSession(request);
      expect(session.calculate(startDate, startDate)).toEqual(result);
    }
  }, 30000);

  it('rejects a reversed settlement across independent and shared intervals', async () => {
    const userId = randomUUID();
    const symbol = `GF_REVERSE_${randomUUID()}`;
    users.push(userId);
    symbols.push(symbol);
    const baselineDate = '2025-12-29';
    const cashDate = '2025-12-30';
    const tradeDate = '2026-01-10';
    const endDate = '2026-01-11';
    const dates = [
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      ...Array.from(
        { length: 11 },
        (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`
      )
    ];
    await prisma.user.create({ data: { id: userId } });
    const account = await prisma.account.create({
      data: { userId, name: 'Reversed settlement', currency: 'EUR' }
    });
    await cashManagement.open({
      userId,
      accountId: account.id,
      date: baselineDate,
      balance: '1000'
    });
    const profile = await prisma.symbolProfile.create({
      data: {
        userId,
        symbol,
        dataSource: DataSource.MANUAL,
        name: symbol,
        currency: 'EUR',
        assetClass: AssetClass.EQUITY,
        assetSubClass: AssetSubClass.STOCK
      }
    });
    const order = await prisma.$transaction(async (transaction) => {
      const created = await transaction.order.create({
        data: {
          userId,
          accountId: account.id,
          accountUserId: userId,
          symbolProfileId: profile.id,
          date: new Date(`${cashDate}T12:00:00.000Z`),
          type: Type.BUY,
          quantity: 1,
          unitPrice: 100,
          fee: 2,
          tax: 1,
          currency: 'EUR'
        },
        include: { SymbolProfile: { select: { currency: true } } }
      });
      await cashManagement.synchronizeOrder(transaction, created, {
        enabled: true
      });
      return created;
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { date: new Date(`${tradeDate}T12:00:00.000Z`) }
    });
    const booked = await prisma.cashEvent.findUniqueOrThrow({
      where: { orderId: order.id }
    });
    expect(booked.date.toISOString().slice(0, 10)).toBe(cashDate);
    expect(booked.value.toFixed()).toBe('-103');
    // Distinct date and sequence: only the order link conflicts.
    await expect(
      prisma.cashEvent.create({
        data: {
          userId,
          accountId: account.id,
          orderId: order.id,
          date: day('2026-01-01'),
          sequence: 999,
          type: 'MOVEMENT',
          value: '-103',
          fee: '0'
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(await prisma.cashEvent.count({ where: { orderId: order.id } })).toBe(
      1
    );
    await prisma.marketData.createMany({
      data: dates.map((date) => ({
        dataSource: DataSource.MANUAL,
        symbol,
        date: day(date),
        marketPrice: 100,
        state: 'CLOSE',
        isCarriedForward: false
      }))
    });
    const request = {
      userId,
      startDate: cashDate,
      endDate,
      baseCurrency: 'EUR',
      includeCurrencyData: true,
      maxAgeDays: 0
    };
    const full = await orchestrator.calculateFinancialPerformance(request);
    expect(full.baselineNav).toMatchObject({
      status: 'available',
      nav: '1000'
    });
    expect(calculateMwrFromDailyNav(full).status).not.toBe('CALCULATED');
    const session = await orchestrator.createFinancialSession(request);
    expect(session.calculate(cashDate, endDate)).toEqual(full);
    for (const [start, end] of [
      [cashDate, cashDate],
      ['2026-01-02', '2026-01-03'],
      [tradeDate, tradeDate]
    ] as const) {
      const result = await orchestrator.calculateFinancialPerformance({
        ...request,
        startDate: start,
        endDate: end
      });
      expect(
        result.performance.days.every(({ nav }) => nav.status === 'unavailable')
      ).toBe(true);
      expect(
        result.externalFlows.every(
          ({ externalNetFlows }) => externalNetFlows === null
        )
      ).toBe(true);
      expect(calculateMwrFromDailyNav(result).status).not.toBe('CALCULATED');
      if (start !== cashDate)
        expect(result.baselineNav.status).toBe('unavailable');
      expect(session.calculate(start, end)).toEqual(result);
    }
  }, 30000);

  it.each([
    {
      scenario: 'USD pending with missing daily FX',
      currency: 'USD',
      type: Type.BUY,
      invalid: 'none',
      nav: [],
      pnl: [],
      neutral: []
    },
    {
      scenario: 'EUR pending and fee-bearing transfer',
      currency: 'EUR',
      type: Type.BUY,
      invalid: 'none',
      nav: [],
      pnl: [],
      neutral: []
    },

    {
      scenario: 'EUR BUY with costs and price gain',
      currency: 'EUR',
      type: Type.BUY,
      invalid: 'none',
      nav: ['1000', '997', '997', '1007', '1007', '1007'],
      pnl: ['-3', '0', '10', '0', '0'],
      neutral: ['997', '997', '1007', '1007', '1007']
    },
    {
      scenario: 'EUR SELL with costs',
      currency: 'EUR',
      type: Type.SELL,
      invalid: 'none',
      nav: ['1000', '997', '997', '997', '997', '997'],
      pnl: ['-3', '0', '0', '0', '0'],
      neutral: ['997', '997', '997', '997', '997']
    },
    {
      scenario: 'USD BUY with costs and historical FX',
      currency: 'USD',
      type: Type.BUY,
      invalid: 'none',
      nav: ['900', '897.3', '947.15', '947.15', '947.15', '947.15'],
      pnl: ['-2.7', '49.85', '0', '0', '0'],
      neutral: ['897.3', '897.3', '897.3', '897.3', '897.3']
    },
    {
      scenario: 'missing settlement',
      currency: 'EUR',
      type: Type.BUY,
      invalid: 'missing',
      nav: [],
      pnl: [],
      neutral: []
    },
    {
      scenario: 'inconsistent settlement',
      currency: 'EUR',
      type: Type.BUY,
      invalid: 'mismatch',
      nav: [],
      pnl: [],
      neutral: []
    }
  ])(
    'qualifies persisted deferred settlement: $scenario',
    async ({ scenario, currency, type, invalid, nav, pnl, neutral }) => {
      const missingDailyFx = scenario === 'USD pending with missing daily FX';
      const overlap = scenario === 'EUR pending and fee-bearing transfer';
      const userId = randomUUID();
      const symbol = `GF_SETTLEMENT_${randomUUID()}`;
      users.push(userId);
      symbols.push(symbol);
      const baselineDate = '2025-12-29';
      const tradeDate = '2025-12-30';
      const settlementDate = '2026-01-02';
      const endDate = '2026-01-03';
      const dates = [
        baselineDate,
        tradeDate,
        '2025-12-31',
        '2026-01-01',
        settlementDate,
        endDate
      ];
      await prisma.user.create({ data: { id: userId } });
      const account = await prisma.account.create({
        data: { userId, name: 'Deferred settlement test', currency }
      });
      await cashManagement.open({
        userId,
        accountId: account.id,
        date: baselineDate,
        balance: '1000'
      });
      const profile = await prisma.symbolProfile.create({
        data: {
          userId,
          symbol,
          dataSource: DataSource.MANUAL,
          name: symbol,
          currency,
          assetClass: AssetClass.EQUITY,
          assetSubClass: AssetSubClass.STOCK
        }
      });

      const createTrade = (
        date: string,
        orderType: Type,
        fee: number,
        tax: number,
        synchronize: boolean
      ) =>
        prisma.$transaction(async (transaction) => {
          const created = await transaction.order.create({
            data: {
              userId,
              accountId: account.id,
              accountUserId: userId,
              symbolProfileId: profile.id,
              date: new Date(`${date}T12:00:00.000Z`),
              type: orderType,
              quantity: 1,
              unitPrice: 100,
              fee,
              tax,
              currency
            },
            include: { SymbolProfile: { select: { currency: true } } }
          });
          if (synchronize)
            await cashManagement.synchronizeOrder(transaction, created, {
              enabled: true
            });
          return created;
        });

      // A sale starts with one fully settled share and 900 units of cash.
      if (type === Type.SELL)
        await createTrade(baselineDate, Type.BUY, 0, 0, true);
      const order = await createTrade(
        invalid === 'missing' ? tradeDate : settlementDate,
        type,
        2,
        1,
        invalid !== 'missing'
      );
      if (invalid !== 'missing') {
        // Persist the trade date separately while leaving the booked cash date unchanged.
        await prisma.order.update({
          where: { id: order.id },
          data: { date: new Date(`${tradeDate}T12:00:00.000Z`) }
        });
        const event = await prisma.cashEvent.findUnique({
          where: { orderId: order.id }
        });
        expect(event?.date.toISOString().slice(0, 10)).toBe(settlementDate);
        expect(event?.value.toFixed()).toBe(type === Type.BUY ? '-103' : '97');
        if (invalid === 'mismatch') {
          // Deliberately corrupt only this isolated fixture's booked amount.
          await prisma.cashEvent.update({
            where: { orderId: order.id },
            data: { value: '-104' }
          });
        }
      } else {
        expect(
          await prisma.cashEvent.findUnique({ where: { orderId: order.id } })
        ).toBeNull();
      }

      const priceGain =
        invalid === 'none' && currency === 'EUR' && type === Type.BUY;
      if (overlap) {
        const other = await prisma.account.create({
          data: { userId, name: 'Overlap destination', currency: 'EUR' }
        });
        await cashManagement.open({
          userId,
          accountId: other.id,
          date: baselineDate,
          balance: '0'
        });
        const transferId = randomUUID();
        for (const [source, destination, amount, counterAmount, fee] of [
          [account, other, '-180', '180', '5'],
          [other, account, '180', '-180', '3']
        ] as const) {
          const state = await cashManagement.get({
            userId,
            accountId: source.id
          });
          await cashManagement.createEvent({
            userId,
            accountId: source.id,
            expectedRevision: state.revision,
            event: {
              date: tradeDate,
              type: 'MOVEMENT',
              amount,
              fee,
              economicClassification: 'EXTERNAL_CAPITAL'
            }
          });
          const updated = await prisma.cashEvent.updateMany({
            where: {
              userId,
              accountId: source.id,
              date: day(tradeDate),
              orderId: null
            },
            data: {
              transferId,
              economicClassification: null,
              transferCounterpartyAccountId: destination.id,
              transferCounterpartyMode: 'CASH',
              transferCounterpartyAmount: counterAmount,
              transferCounterpartyCurrency: 'EUR'
            }
          });
          expect(updated.count).toBe(1);
        }
      }

      await prisma.marketData.createMany({
        data: dates.map((date) => ({
          dataSource: DataSource.MANUAL,
          symbol,
          date: day(date),
          marketPrice: priceGain && date >= '2026-01-01' ? 110 : 100,
          state: 'CLOSE',
          isCarriedForward: false
        }))
      });

      if (currency === 'USD') {
        expect(
          await prisma.marketData.count({
            where: {
              dataSource: DataSource.YAHOO,
              symbol: { in: ['USDEUR', 'EURUSD'] },
              date: { in: dates.map(day) }
            }
          })
        ).toBe(0);
        for (const date of dates) {
          if (missingDailyFx && date === '2025-12-31') continue;
          const quote = await prisma.marketData.create({
            data: {
              dataSource: DataSource.YAHOO,
              symbol: 'USDEUR',
              date: day(date),
              marketPrice: date <= tradeDate ? 0.9 : 0.95,
              state: 'CLOSE',
              isCarriedForward: false
            }
          });
          marketDataIds.push(quote.id);
        }
      }

      const request = {
        userId,
        startDate: tradeDate,
        endDate,
        baseCurrency: 'EUR',
        includeCurrencyData: true,
        maxAgeDays: 0
      };
      const result = await orchestrator.calculateFinancialPerformance(request);
      const session = await orchestrator.createFinancialSession(request);
      expect(session.calculate(tradeDate, endDate)).toEqual(result);
      const mwr = calculateMwrFromDailyNav(result);
      const chart = calculatePortfolioMwrDualChart(result, dates.slice(1));
      expect(chart.status).toBe('HANDLED');
      if (chart.status !== 'HANDLED')
        throw new Error('Expected handled MWR chart');

      const intervals = [
        [tradeDate, tradeDate],
        ['2025-12-31', '2026-01-01'],
        [settlementDate, settlementDate],
        [endDate, endDate]
      ] as const;

      if (missingDailyFx) {
        expect(result.baselineNav).toMatchObject({
          status: 'available',
          nav: '900'
        });
        expect(result.performance.days[0].nav).toMatchObject({
          status: 'available',
          nav: '897.3'
        });
        expect(result.performance.days[1].nav.status).toBe('unavailable');
        expect(result.performance.days[2].nav).toMatchObject({
          status: 'available',
          nav: '947.15'
        });
        expect(chart.points[1].withCurrencyEffect).toBeNull();
        expect(chart.points[1].withoutCurrencyEffect).toBeNull();
        expect(result.externalFlows).toEqual(
          dates.slice(1).map((date) => ({ date, externalNetFlows: '0' }))
        );
        const gapRequest = {
          ...request,
          startDate: '2025-12-31',
          endDate: '2025-12-31'
        };
        const gap =
          await orchestrator.calculateFinancialPerformance(gapRequest);
        expect(calculateMwrFromDailyNav(gap).status).not.toBe('CALCULATED');
        expect(
          session.calculate(gapRequest.startDate, gapRequest.endDate)
        ).toEqual(gap);
        const recovery = await orchestrator.calculateFinancialPerformance({
          ...request,
          startDate: endDate
        });
        expect(recovery.baselineNav).toMatchObject({
          status: 'available',
          nav: '947.15'
        });
        expect(calculateMwrFromDailyNav(recovery).status).toBe('CALCULATED');
        expect(session.calculate(endDate, endDate)).toEqual(recovery);
        return;
      }
      if (overlap) {
        expect(result.baselineNav).toMatchObject({
          status: 'available',
          nav: '1000'
        });
        expect(result.performance.days.map(({ nav: value }) => value)).toEqual(
          dates.slice(1).map((date, index) => ({
            date,
            status: 'available',
            nav: ['989', '989', '999', '999', '999'][index]
          }))
        );
        expect(result.performance.days.map(({ pnl: value }) => value)).toEqual(
          ['-11', '0', '10', '0', '0'].map((dailyPnl) => ({
            status: 'available',
            dailyPnl
          }))
        );
        expect(result.externalFlows).toEqual(
          dates.slice(1).map((date) => ({ date, externalNetFlows: '0' }))
        );
        expect(mwr.status).toBe('CALCULATED');
        if (mwr.status === 'CALCULATED')
          expect(mwr.periodReturn).toBeCloseTo(-0.001, 10);
        expect(chart.points.at(-1)?.withCurrencyEffect).toBeCloseTo(-0.001, 10);
        expect(chart.points.at(-1)?.withoutCurrencyEffect).toBeCloseTo(
          -0.001,
          10
        );
        for (const [start, end] of intervals) {
          expect(session.calculate(start, end)).toEqual(
            await orchestrator.calculateFinancialPerformance({
              ...request,
              startDate: start,
              endDate: end
            })
          );
        }
        return;
      }

      if (invalid !== 'none') {
        expect(result.baselineNav).toMatchObject({
          status: 'available',
          nav: '1000'
        });
        expect(result.performance.days[0].nav).toMatchObject({
          status: 'unavailable',
          reason: 'missing_pending_settlement'
        });
        expect(result.externalFlows[0].externalNetFlows).toBeNull();
        expect(mwr.status).not.toBe('CALCULATED');
        expect(
          chart.points.every(
            ({ withCurrencyEffect, withoutCurrencyEffect }) =>
              withCurrencyEffect === null && withoutCurrencyEffect === null
          )
        ).toBe(true);
        const gapRequest = {
          ...request,
          startDate: '2025-12-31',
          endDate: '2026-01-01'
        };
        const gap =
          await orchestrator.calculateFinancialPerformance(gapRequest);
        expect(gap.baselineNav).toMatchObject({
          status: 'unavailable',
          reason: 'missing_pending_settlement'
        });
        expect(
          gap.externalFlows.every(
            ({ externalNetFlows }) => externalNetFlows === null
          )
        ).toBe(true);
        expect(calculateMwrFromDailyNav(gap).status).not.toBe('CALCULATED');
        expect(
          session.calculate(gapRequest.startDate, gapRequest.endDate)
        ).toEqual(gap);
        return;
      }

      expect(result.mwrPerimeter.status).toBe('CERTIFIED');
      expect(result.baselineNav).toMatchObject({
        status: 'available',
        nav: nav[0]
      });
      expect(result.performance.days.map(({ nav: value }) => value)).toEqual(
        dates.slice(1).map((date, index) => ({
          date,
          status: 'available',
          nav: nav[index + 1]
        }))
      );
      expect(result.performance.days.map(({ pnl: value }) => value)).toEqual(
        pnl.map((dailyPnl) => ({ status: 'available', dailyPnl }))
      );
      expect(result.externalFlows).toEqual(
        dates.slice(1).map((date) => ({ date, externalNetFlows: '0' }))
      );
      expect(result.currencyData?.certification).toEqual(
        dates.slice(1).map((date) => ({ date, status: 'VERIFIED' }))
      );
      expect(
        result.currencyData?.days.map(
          ({ pendingSettlements }) => pendingSettlements ?? []
        )
      ).toEqual(
        dates.map((date) =>
          date >= tradeDate && date < settlementDate
            ? [{ currency, amount: type === Type.BUY ? '-103' : '97' }]
            : []
        )
      );
      expect(result.currencyData?.days.map(({ cash }) => cash)).toEqual(
        dates.map((date) => [
          {
            currency,
            amount:
              type === Type.BUY
                ? date < settlementDate
                  ? '1000'
                  : '897'
                : date < settlementDate
                  ? '900'
                  : '997'
          }
        ])
      );
      expect(mwr.status).toBe('CALCULATED');
      if (mwr.status !== 'CALCULATED')
        throw new Error('Expected calculated MWR');
      expect(mwr.periodReturn).toBeCloseTo(
        Number(nav[nav.length - 1]) / Number(nav[0]) - 1,
        10
      );
      for (const [index, point] of chart.points.entries()) {
        expect(point.withCurrencyEffect).toBeCloseTo(
          Number(nav[index + 1]) / Number(nav[0]) - 1,
          10
        );
        expect(point.withoutCurrencyEffect).toBeCloseTo(
          Number(neutral[index]) / Number(nav[0]) - 1,
          10
        );
      }

      for (const [start, end] of intervals) {
        const independent = await orchestrator.calculateFinancialPerformance({
          ...request,
          startDate: start,
          endDate: end
        });
        const shared = session.calculate(start, end);
        expect(shared).toEqual(independent);
        const opening = nav[dates.indexOf(start) - 1];
        const closing = nav[dates.indexOf(end)];
        expect(shared.baselineNav).toMatchObject({
          status: 'available',
          nav: opening
        });
        expect(shared.performance.days.at(-1)?.nav).toMatchObject({
          status: 'available',
          nav: closing
        });
        const intervalMwr = calculateMwrFromDailyNav(shared);
        expect(intervalMwr.status).toBe('CALCULATED');
        if (intervalMwr.status !== 'CALCULATED')
          throw new Error('Expected calculated interval MWR');
        expect(intervalMwr.periodReturn).toBeCloseTo(
          Number(closing) / Number(opening) - 1,
          10
        );
        const intervalChart = calculatePortfolioMwrDualChart(shared, [end]);
        expect(intervalChart.status).toBe('HANDLED');
        if (intervalChart.status !== 'HANDLED')
          throw new Error('Expected handled interval chart');
        // All cases use a single native currency. A fresh reference rate is
        // used for each subinterval; changing only FX does not change neutral MWR.
        const neutralOpening =
          start === tradeDate ? nav[0] : neutral[dates.indexOf(start) - 2];
        const neutralClosing = neutral[dates.indexOf(end) - 1];
        expect(intervalChart.points[0].withoutCurrencyEffect).toBeCloseTo(
          Number(neutralClosing) / Number(neutralOpening) - 1,
          10
        );
      }
    },
    30000
  );

  it.each([
    {
      BASELINE_DATE: '2026-10-01',
      START_DATE: '2026-10-02',
      END_DATE: '2026-10-03'
    },
    {
      BASELINE_DATE: '2025-12-30',
      START_DATE: '2025-12-31',
      END_DATE: '2026-01-01'
    }
  ])(
    'calculates NAV and PnL from persisted securities, cash and external flows ($START_DATE to $END_DATE)',
    async ({ BASELINE_DATE, START_DATE, END_DATE }) => {
      const userId = randomUUID();
      const symbol = `GF_PNL_${randomUUID()}`;

      users.push(userId);
      symbols.push(symbol);

      await prisma.user.create({
        data: { id: userId }
      });

      const account = await prisma.account.create({
        data: {
          userId,
          currency: 'EUR',
          name: 'Daily NAV integration test'
        }
      });

      // Opening cash represents the portfolio baseline.
      const opening = await cashManagement.open({
        userId,
        accountId: account.id,
        date: BASELINE_DATE,
        balance: '3000'
      });

      const profile = await prisma.symbolProfile.create({
        data: {
          userId,
          dataSource: DataSource.MANUAL,
          symbol,
          name: 'Daily NAV integration asset',
          currency: 'EUR',
          assetClass: AssetClass.EQUITY,
          assetSubClass: AssetSubClass.STOCK
        }
      });

      const order = await prisma.$transaction(async (transaction) => {
        const created = await transaction.order.create({
          data: {
            userId,
            accountId: account.id,
            accountUserId: userId,
            symbolProfileId: profile.id,
            date: new Date(`${START_DATE}T12:00:00.000Z`),
            type: Type.BUY,
            quantity: 10,
            unitPrice: 100,
            fee: 0,
            tax: 0,
            currency: 'EUR'
          },
          include: {
            SymbolProfile: {
              select: { currency: true }
            }
          }
        });

        await cashManagement.synchronizeOrder(transaction, created, {
          enabled: true
        });

        return created;
      });

      // The BUY must reduce managed cash by exactly EUR 1,000.
      const afterPurchase = await cashManagement.get({
        userId,
        accountId: account.id
      });

      expect(afterPurchase.revision).toBeGreaterThan(opening.revision);

      expect(
        afterPurchase.balances.find(({ date }) => date === START_DATE)?.value
      ).toBe('2000');

      // Persist historical closing prices.
      await prisma.marketData.createMany({
        data: [
          {
            dataSource: DataSource.MANUAL,
            symbol,
            date: day(START_DATE),
            marketPrice: 100,
            state: 'CLOSE'
          },
          {
            dataSource: DataSource.MANUAL,
            symbol,
            date: day(END_DATE),
            marketPrice: 110,
            state: 'CLOSE'
          }
        ]
      });

      // External capital is recorded through the public cash ledger API.
      await cashManagement.createEvent({
        userId,
        accountId: account.id,
        expectedRevision: afterPurchase.revision,
        event: {
          date: END_DATE,
          type: 'MOVEMENT',
          amount: '500',
          economicClassification: 'EXTERNAL_CAPITAL'
        }
      });

      // Confirm that the fixture is fully persisted before calculation.
      expect(
        await prisma.order.count({
          where: { userId, id: order.id }
        })
      ).toBe(1);

      expect(
        await prisma.marketData.count({
          where: {
            dataSource: DataSource.MANUAL,
            symbol
          }
        })
      ).toBe(2);

      const persistedEvents = await prisma.cashEvent.findMany({
        where: { userId, accountId: account.id },
        orderBy: [{ date: 'asc' }, { sequence: 'asc' }]
      });

      expect(persistedEvents).toHaveLength(2);
      expect(
        persistedEvents
          .find(({ orderId }) => orderId === order.id)
          ?.value.toString()
      ).toBe('-1000');

      expect(
        persistedEvents
          .find(
            ({ economicClassification }) =>
              economicClassification === 'EXTERNAL_CAPITAL'
          )
          ?.value.toString()
      ).toBe('500');

      const result = await orchestrator.calculateDailyPerformance({
        userId,
        startDate: START_DATE,
        endDate: END_DATE,
        baseCurrency: 'EUR'
      });

      expect(result.days).toHaveLength(2);

      expect(result.days[0]).toMatchObject({
        date: START_DATE,
        nav: {
          status: 'available',
          nav: '3000'
        },
        pnl: {
          status: 'available',
          dailyPnl: '0'
        }
      });

      expect(result.days[1]).toMatchObject({
        date: END_DATE,
        nav: {
          status: 'available',
          nav: '3600'
        },
        pnl: {
          status: 'available',
          dailyPnl: '100'
        }
      });

      await verifySessionEquivalence(userId, START_DATE, END_DATE);
    },
    30000
  );

  it.each([
    {
      BASELINE_DATE: '2026-10-01',
      START_DATE: '2026-10-02',
      END_DATE: '2026-10-03'
    },
    {
      BASELINE_DATE: '2025-12-30',
      START_DATE: '2025-12-31',
      END_DATE: '2026-01-01'
    }
  ])(
    'calculates USD securities and cash using persisted historical FX ($START_DATE to $END_DATE)',
    async ({ BASELINE_DATE, START_DATE, END_DATE }) => {
      const userId = randomUUID();
      const symbol = `GF_PNL_USD_${randomUUID()}`;

      users.push(userId);
      symbols.push(symbol);

      await prisma.user.create({
        data: { id: userId }
      });

      const account = await prisma.account.create({
        data: {
          userId,
          currency: 'USD',
          name: 'Daily NAV USD integration test'
        }
      });

      // Baseline: USD 1,000 converted at 0.90 USD/EUR.
      await cashManagement.open({
        userId,
        accountId: account.id,
        date: BASELINE_DATE,
        balance: '1000'
      });

      const profile = await prisma.symbolProfile.create({
        data: {
          userId,
          dataSource: DataSource.MANUAL,
          symbol,
          name: 'Daily NAV USD integration asset',
          currency: 'USD',
          assetClass: AssetClass.EQUITY,
          assetSubClass: AssetSubClass.STOCK
        }
      });

      const order = await prisma.$transaction(async (transaction) => {
        const created = await transaction.order.create({
          data: {
            userId,
            accountId: account.id,
            accountUserId: userId,
            symbolProfileId: profile.id,
            date: new Date(`${START_DATE}T12:00:00.000Z`),
            type: Type.BUY,
            quantity: 10,
            unitPrice: 100,
            fee: 0,
            tax: 0,
            currency: 'USD'
          },
          include: {
            SymbolProfile: {
              select: { currency: true }
            }
          }
        });

        await cashManagement.synchronizeOrder(transaction, created, {
          enabled: true
        });

        return created;
      });

      const afterPurchase = await cashManagement.get({
        userId,
        accountId: account.id
      });

      expect(
        afterPurchase.balances.find(({ date }) => date === START_DATE)?.value
      ).toBe('0');

      // Securities closing prices, persisted independently from FX.
      await prisma.marketData.createMany({
        data: [
          {
            dataSource: DataSource.MANUAL,
            symbol,
            date: day(START_DATE),
            marketPrice: 100,
            state: 'CLOSE'
          },
          {
            dataSource: DataSource.MANUAL,
            symbol,
            date: day(END_DATE),
            marketPrice: 110,
            state: 'CLOSE'
          }
        ]
      });

      // Protect existing Yahoo FX records before inserting test quotes.
      const fxDates = [BASELINE_DATE, START_DATE, END_DATE];

      const existingFx = await prisma.marketData.findMany({
        where: {
          dataSource: DataSource.YAHOO,
          symbol: 'USDEUR',
          date: { in: fxDates.map(day) }
        },
        select: {
          id: true,
          date: true
        }
      });

      if (existingFx.length !== 0) {
        throw new Error(
          'USDEUR test dates are not available; existing market data was preserved'
        );
      }

      const fxQuotes = [
        { date: BASELINE_DATE, marketPrice: 0.9 },
        { date: START_DATE, marketPrice: 0.9 },
        { date: END_DATE, marketPrice: 0.95 }
      ];

      for (const quote of fxQuotes) {
        const created = await prisma.marketData.create({
          data: {
            dataSource: DataSource.YAHOO,
            symbol: 'USDEUR',
            date: day(quote.date),
            marketPrice: quote.marketPrice,
            state: 'CLOSE',
            isCarriedForward: false
          }
        });

        marketDataIds.push(created.id);
      }

      expect(
        await prisma.marketData.count({
          where: {
            dataSource: DataSource.YAHOO,
            symbol: 'USDEUR',
            date: { in: fxDates.map(day) }
          }
        })
      ).toBe(3);

      // Confirm the real order and its associated cash effect.
      expect(
        await prisma.order.count({
          where: { userId, id: order.id }
        })
      ).toBe(1);

      const persistedEvents = await prisma.cashEvent.findMany({
        where: { userId, accountId: account.id }
      });

      expect(persistedEvents).toHaveLength(1);
      expect(persistedEvents[0].value.toString()).toBe('-1000');

      const result = await orchestrator.calculateDailyPerformance({
        userId,
        startDate: START_DATE,
        endDate: END_DATE,
        baseCurrency: 'EUR'
      });

      expect(result.days).toHaveLength(2);

      expect(result.days[0]).toMatchObject({
        date: START_DATE,
        nav: {
          status: 'available',
          nav: '900'
        },
        pnl: {
          status: 'available',
          dailyPnl: '0'
        }
      });

      expect(result.days[1]).toMatchObject({
        date: END_DATE,
        nav: {
          status: 'available',
          nav: '1045'
        },
        pnl: {
          status: 'available',
          dailyPnl: '145'
        }
      });

      await verifySessionEquivalence(userId, START_DATE, END_DATE);
    },
    30000
  );

  it.each([
    { costs: false, malformed: false, checkpoint: false },
    { costs: true, malformed: false, checkpoint: false },
    { costs: false, malformed: true, checkpoint: false },
    { costs: false, malformed: false, checkpoint: true }
  ])(
    'qualifies persisted transfer perimeter (costs=$costs, malformed=$malformed, checkpoint=$checkpoint)',
    async ({ costs, malformed, checkpoint }) => {
      const userId = randomUUID();
      const baselineDate = '2025-12-30';
      const startDate = '2025-12-31';
      const endDate = '2026-01-01';
      users.push(userId);
      await prisma.user.create({ data: { id: userId } });

      async function openAccount(name: string, balance: string) {
        const account = await prisma.account.create({
          data: { userId, name, currency: 'EUR' }
        });
        await cashManagement.open({
          userId,
          accountId: account.id,
          date: baselineDate,
          balance
        });
        return account.id;
      }

      const from = await openAccount('Transfer source', '1000');
      const to = await openAccount('Transfer destination', '500');
      const unrelated = await openAccount('Unrelated account', '200');

      async function movement(
        accountId: string,
        amount: string,
        expense = false
      ) {
        const state = await cashManagement.get({ userId, accountId });
        await cashManagement.createEvent({
          userId,
          accountId,
          expectedRevision: state.revision,
          event: {
            date: startDate,
            type: 'MOVEMENT',
            amount,
            economicClassification: expense ? 'EXPENSE' : 'EXTERNAL_CAPITAL'
          }
        });
      }

      await movement(from, '-400');
      await movement(to, '400');
      const transferId = randomUUID();

      // Attach historical transfer metadata to the persisted movements.
      // The public transfer API uses today's date; balances remain unchanged.
      for (const [accountId, other, amount] of [
        [from, to, '400'],
        [to, from, '-400']
      ]) {
        if (malformed && accountId === to) continue;
        const updated = await prisma.cashEvent.updateMany({
          where: { userId, accountId, date: day(startDate) },
          data: {
            transferId,
            economicClassification: null,
            transferCounterpartyAccountId: other,
            transferCounterpartyMode: 'CASH',
            transferCounterpartyAmount: amount,
            transferCounterpartyCurrency: 'EUR'
          }
        });
        expect(updated.count).toBe(1);
      }

      if (costs) {
        await movement(from, '-5', true);
        await movement(to, '-3', true);
      }

      if (checkpoint) {
        const state = await cashManagement.get({ userId, accountId: from });
        await cashManagement.createEvent({
          userId,
          accountId: from,
          expectedRevision: state.revision,
          event: { date: endDate, type: 'CHECKPOINT', balance: '590' }
        });
      }

      const scopes = [
        {
          accountIds: [from, to],
          opening: '1500',
          closing: costs ? '1492' : checkpoint ? '1490' : '1500',
          flow: '0'
        },
        {
          accountIds: [from],
          opening: '1000',
          closing: costs ? '595' : checkpoint ? '590' : '600',
          flow: '-400'
        },
        {
          accountIds: [to],
          opening: '500',
          closing: costs ? '897' : '900',
          flow: '400'
        },
        { accountIds: [unrelated], opening: '200', closing: '200', flow: '0' }
      ];

      for (const scope of scopes) {
        const request = {
          userId,
          accountIds: scope.accountIds,
          startDate,
          endDate,
          baseCurrency: 'EUR',
          includeCurrencyData: true
        };
        const result =
          await orchestrator.calculateFinancialPerformance(request);
        expect(result.baselineNav).toMatchObject({
          status: 'available',
          nav: scope.opening
        });
        expect(result.performance.days.at(-1)?.nav).toMatchObject({
          status: 'available',
          nav: scope.closing
        });
        const affected =
          scope.accountIds.includes(from) || scope.accountIds.includes(to);
        expect(result.externalFlows).toEqual([
          {
            date: startDate,
            externalNetFlows: malformed && affected ? null : scope.flow
          },
          {
            date: endDate,
            externalNetFlows:
              checkpoint && scope.accountIds.includes(from) ? null : '0'
          }
        ]);
        const mwr = calculateMwrFromDailyNav(result);
        if (
          (malformed && affected) ||
          (checkpoint && scope.accountIds.includes(from))
        ) {
          expect(mwr.status).not.toBe('CALCULATED');
        } else {
          expect(mwr.status).toBe('CALCULATED');
          if (mwr.status === 'CALCULATED') {
            if (!costs || !affected)
              expect(mwr.periodReturn).toBeCloseTo(0, 10);
            else if (scope.accountIds.length === 2)
              expect(mwr.periodReturn).toBeCloseTo(-8 / 1500, 10);
          }
        }
        const session = await orchestrator.createFinancialSession(request);
        expect(session.calculate(startDate, endDate)).toEqual(result);
        for (const date of [startDate, endDate]) {
          expect(session.calculate(date, date)).toEqual(
            await orchestrator.calculateFinancialPerformance({
              ...request,
              startDate: date,
              endDate: date
            })
          );
        }
      }
    },
    30000
  );
});
