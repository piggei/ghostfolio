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

import { calculatePortfolioMwrCalendar } from './calculator/mwr/portfolio-mwr-calendar';
import { calculatePortfolioMwrDualChart } from './calculator/mwr/portfolio-mwr-dual-chart';
import { calculateMwrFromDailyNav } from './calculator/mwr/portfolio-mwr-nav-adapter';
import { DailyNavOrchestratorService } from './daily-nav-orchestrator.service';

const databaseUrl = process.env.CASH_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

describeDatabase('C06 certified capital bootstrap (PostgreSQL)', () => {
  let prisma: PrismaService;
  let orchestrator: DailyNavOrchestratorService;
  let cashManagement: CashManagementService;
  const users: string[] = [];
  const assets: { id: string; symbol: string }[] = [];
  const prior = '2026-11-17';
  const opening = '2026-11-18';
  const following = '2026-11-19';
  const end = '2026-12-19';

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
  }, 30000);

  afterAll(async () => {
    if (!prisma) return;
    try {
      for (const { symbol } of assets) {
        await prisma.marketData.deleteMany({
          where: { dataSource: 'MANUAL', symbol }
        });
      }
      if (users.length > 0) {
        await prisma.cashEvent.deleteMany({ where: { userId: { in: users } } });
        await prisma.user.deleteMany({ where: { id: { in: users } } });
      }
      for (const id of users) {
        await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE scope = ${`user:${id}`}`;
      }
      for (const { id, symbol } of assets) {
        await prisma.$executeRaw`DELETE FROM "PortfolioSnapshotRevision" WHERE scope = ${`asset:${id}`} OR scope = portfolio_snapshot_market_scope('MANUAL', ${symbol})`;
        await prisma.$executeRaw`DELETE FROM "PortfolioMarketSeriesGeneration" WHERE "dataSource" = 'MANUAL' AND symbol = ${symbol}`;
      }
    } finally {
      await prisma.$disconnect();
    }
  }, 30000);

  async function createAccount() {
    const userId = randomUUID();
    users.push(userId);
    await prisma.user.create({ data: { id: userId } });
    const account = await prisma.account.create({
      data: { userId, name: 'C06 capital bootstrap', currency: 'EUR' }
    });
    return { userId, accountId: account.id };
  }

  type Scope = Awaited<ReturnType<typeof createAccount>>;

  async function open(scope: Scope, balance = '0', date = opening) {
    return cashManagement.open({ ...scope, date, balance });
  }

  async function movement(
    scope: Scope,
    amount: string,
    date = opening,
    certified = true
  ) {
    const state = await cashManagement.get(scope);
    return cashManagement.createEvent({
      ...scope,
      expectedRevision: state.revision,
      event: {
        date,
        type: 'MOVEMENT',
        amount,
        ...(certified
          ? { economicClassification: 'EXTERNAL_CAPITAL' as const }
          : {})
      }
    });
  }

  function request(userId: string, startDate = opening, endDate = end) {
    return {
      userId,
      startDate,
      endDate,
      baseCurrency: 'EUR',
      includeCurrencyData: true
    };
  }

  async function profile(userId: string) {
    const symbol = `C06_BOOTSTRAP_${randomUUID()}`;
    const created = await prisma.symbolProfile.create({
      data: {
        userId,
        symbol,
        name: 'C06 certified capital asset',
        dataSource: DataSource.MANUAL,
        currency: 'EUR',
        assetClass: AssetClass.EQUITY,
        assetSubClass: AssetSubClass.STOCK
      }
    });
    assets.push({ id: created.id, symbol });
    return created;
  }

  function expectZero(
    financial: Awaited<
      ReturnType<DailyNavOrchestratorService['calculateFinancialPerformance']>
    >
  ) {
    const result = calculateMwrFromDailyNav(financial);
    expect(result.status).toBe('CALCULATED');
    if (result.status !== 'CALCULATED')
      throw new Error('Expected calculated MWR');
    expect(result.periodReturn).toBeCloseTo(0, 10);
    expect(result.annualizedReturn).toBeCloseTo(0, 10);
  }

  it('reproduces certified same-day initial capital across PnL, MWR, Calendar and session intervals', async () => {
    const scope = await createAccount();
    await open(scope);
    await movement(scope, '1000');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.mwrPerimeter.status).toBe('CERTIFIED');
    expect(financial.baselineNav).toEqual({
      date: prior,
      status: 'available',
      nav: '0'
    });
    expect(financial.openingBoundaryNav).toEqual(financial.baselineNav);
    expect(financial.externalFlows[0]).toEqual({
      date: opening,
      externalNetFlows: '1000'
    });
    expect(financial.performance.days[0]).toEqual({
      date: opening,
      nav: { date: opening, status: 'available', nav: '1000' },
      pnl: { status: 'available', dailyPnl: '0' }
    });
    expect(
      financial.performance.days.every(
        ({ nav, pnl }) =>
          nav.status === 'available' &&
          nav.nav === '1000' &&
          pnl.status === 'available' &&
          pnl.dailyPnl === '0'
      )
    ).toBe(true);
    expectZero(financial);
    const chart = calculatePortfolioMwrDualChart(financial, [
      opening,
      following,
      end
    ]);
    expect(chart.status).toBe('HANDLED');
    if (chart.status !== 'HANDLED')
      throw new Error('Expected patrimonial chart');
    expect(chart.points[0]).toMatchObject({
      withCurrencyEffect: null,
      withoutCurrencyEffect: null
    });
    for (const point of chart.points.slice(1)) {
      expect(point.withCurrencyEffect).not.toBeNull();
      expect(point.withoutCurrencyEffect).not.toBeNull();
      expect(point.withCurrencyEffect).toBeCloseTo(0, 10);
      expect(point.withoutCurrencyEffect).toBeCloseTo(0, 10);
    }
    const wide = await orchestrator.calculateFinancialPerformance(
      request(scope.userId, prior)
    );
    expect(wide.baselineNav.status).toBe('unavailable');
    const publicWide = await orchestrator.calculateDailyPerformance(
      request(scope.userId, prior)
    );
    expect(publicWide).toEqual({
      ...wide.performance,
      certifiedOpeningDate: opening
    });
    expect(publicWide.days[0].nav.status).toBe('unavailable');
    expect(publicWide.days[0].pnl.status).toBe('unavailable');
    expect(publicWide.days[1].pnl).toEqual({
      status: 'available',
      dailyPnl: '0'
    });
    const publicOpening = await orchestrator.calculateDailyPerformance(
      request(scope.userId)
    );
    expect(publicOpening).toEqual({
      ...financial.performance,
      certifiedOpeningDate: opening
    });
    const later = await orchestrator.calculateDailyPerformance(
      request(scope.userId, following)
    );
    expect(later).not.toHaveProperty('certifiedOpeningDate');
    expect(wide.performance.days[0].nav).toEqual({
      date: prior,
      status: 'unavailable',
      nav: null,
      reason: 'missing_cash_balance'
    });
    expect(wide.performance.days[1].pnl).toEqual({
      status: 'available',
      dailyPnl: '0'
    });
    const calendar = calculatePortfolioMwrCalendar(wide, [
      { startDate: prior, endDate: end },
      { startDate: opening, endDate: end },
      { startDate: following, endDate: end },
      { startDate: opening, endDate: opening },
      { startDate: prior, endDate: prior }
    ]);
    expect(calendar.status).toBe('HANDLED');
    if (calendar.status !== 'HANDLED')
      throw new Error('Expected patrimonial calendar');
    expect(calendar.periods[0]).not.toHaveProperty('percentage');
    for (const item of calendar.periods.slice(1, 3)) {
      expect(item.percentage).toBeDefined();
      expect(item.percentage).toBeCloseTo(0, 10);
    }
    expect(calendar.periods[3]).not.toHaveProperty('percentage');
    expect(calendar.periods[4]).not.toHaveProperty('percentage');
    const session = await orchestrator.createFinancialSession(
      request(scope.userId, prior)
    );
    expect(session.calculate(opening, end)).toEqual(financial);
    const preceding = await orchestrator.calculateFinancialPerformance(
      request(scope.userId, prior, prior)
    );
    expect(session.calculate(prior, prior)).toEqual(preceding);
    expect(
      await orchestrator.calculateDailyPerformance(
        request(scope.userId, prior, prior)
      )
    ).toEqual(preceding.performance);
  }, 30000);

  it('handles a later first contribution without assigning a return to the empty day', async () => {
    const scope = await createAccount();
    await open(scope);
    await movement(scope, '1000', following);
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.baselineNav).toMatchObject({
      status: 'available',
      nav: '0'
    });
    expect(financial.performance.days[0]).toMatchObject({
      nav: { status: 'available', nav: '0' },
      pnl: { status: 'available', dailyPnl: '0' }
    });
    expect(financial.externalFlows.slice(0, 2)).toEqual([
      { date: opening, externalNetFlows: '0' },
      { date: following, externalNetFlows: '1000' }
    ]);
    expectZero(financial);
    const chart = calculatePortfolioMwrDualChart(financial, [
      opening,
      following,
      end
    ]);
    expect(chart.status).toBe('HANDLED');
    if (chart.status !== 'HANDLED')
      throw new Error('Expected patrimonial chart');
    expect(chart.points[0].withCurrencyEffect).toBeNull();
    expect(chart.points[1].withCurrencyEffect).toBeNull();
    expect(chart.points[2].withCurrencyEffect).toBeCloseTo(0, 10);
    expect(chart.points[2].withoutCurrencyEffect).toBeCloseTo(0, 10);
  }, 30000);

  it('keeps an unfunded zero portfolio return unavailable', async () => {
    const scope = await createAccount();
    await open(scope);
    const result = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(result.baselineNav).toMatchObject({ status: 'available', nav: '0' });
    expect(calculateMwrFromDailyNav(result).status).toBe('UNAVAILABLE');
  });

  it('preserves the unavailable historical opening and later zero return', async () => {
    const scope = await createAccount();
    await open(scope, '1000');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.openingBoundaryNav).toBeUndefined();
    expect(financial.baselineNav.status).toBe('unavailable');
    expect(financial.externalFlows[0].externalNetFlows).toBeNull();
    expect(
      await orchestrator.calculateDailyPerformance(request(scope.userId))
    ).toEqual(financial.performance);
    expect(calculateMwrFromDailyNav(financial).status).toBe('UNAVAILABLE');
    expectZero(
      await orchestrator.calculateFinancialPerformance(
        request(scope.userId, following)
      )
    );
  });

  it('does not bootstrap an account with persisted preceding cash history', async () => {
    const scope = await createAccount();
    await prisma.accountBalance.create({
      data: { ...scope, date: day(prior), value: 100 }
    });
    await open(scope);
    await movement(scope, '1000');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.openingBoundaryNav).toBeUndefined();
    expect(financial.baselineNav.status).toBe('unavailable');
    expect(calculateMwrFromDailyNav(financial).status).toBe('UNAVAILABLE');
  });

  it('does not bootstrap after preceding securities history even if the positions are closed', async () => {
    const scope = await createAccount();
    const asset = await profile(scope.userId);
    await prisma.order.createMany({
      data: [
        {
          ...scope,
          accountUserId: scope.userId,
          symbolProfileId: asset.id,
          type: Type.BUY,
          currency: 'EUR',
          date: day('2026-11-15'),
          quantity: 1,
          unitPrice: 100,
          fee: 0
        },
        {
          ...scope,
          accountUserId: scope.userId,
          symbolProfileId: asset.id,
          type: Type.SELL,
          currency: 'EUR',
          date: day(prior),
          quantity: 1,
          unitPrice: 100,
          fee: 0
        }
      ]
    });
    await open(scope);
    await movement(scope, '1000');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.openingBoundaryNav).toBeUndefined();
    expect(financial.baselineNav.status).toBe('unavailable');
    expect(calculateMwrFromDailyNav(financial).status).toBe('UNAVAILABLE');
  });

  it('does not bootstrap a perimeter containing different opening boundaries', async () => {
    const scope = await createAccount();
    const another = await prisma.account.create({
      data: {
        userId: scope.userId,
        currency: 'EUR',
        name: 'Partial historical coverage'
      }
    });
    await open({ userId: scope.userId, accountId: another.id }, '1000', prior);
    await open(scope);
    await movement(scope, '1000');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.openingBoundaryNav).toBeUndefined();
    expect(financial.baselineNav.status).toBe('unavailable');
    expect(calculateMwrFromDailyNav(financial).status).toBe('UNAVAILABLE');
  });

  it('does not certify unclassified funding', async () => {
    const scope = await createAccount();
    await open(scope);
    await movement(scope, '1000', opening, false);
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.openingBoundaryNav).toBeUndefined();
    expect(financial.externalFlows[0].externalNetFlows).toBeNull();
    expect(calculateMwrFromDailyNav(financial).status).toBe('UNAVAILABLE');
  });

  it('retains the original boundary after purchase, revaluation, contribution and withdrawal', async () => {
    const scope = await createAccount();
    await open(scope);
    await movement(scope, '1000');
    const asset = await profile(scope.userId);
    const buy = '2026-11-23';
    const revalue = '2026-11-30';
    await prisma.$transaction(async (transaction) => {
      const order = await transaction.order.create({
        data: {
          ...scope,
          accountUserId: scope.userId,
          symbolProfileId: asset.id,
          type: Type.BUY,
          currency: 'EUR',
          date: day(buy),
          quantity: 5,
          unitPrice: 100,
          fee: 0,
          tax: 0
        },
        include: { SymbolProfile: { select: { currency: true } } }
      });
      await cashManagement.synchronizeOrder(transaction, order, {
        enabled: true
      });
    });
    const marketData = [];
    for (
      const date = day(buy);
      date <= day(end);
      date.setUTCDate(date.getUTCDate() + 1)
    ) {
      marketData.push({
        dataSource: DataSource.MANUAL,
        symbol: asset.symbol,
        date: new Date(date),
        marketPrice: date < day(revalue) ? 100 : 120,
        state: 'CLOSE' as const
      });
    }
    await prisma.marketData.createMany({ data: marketData });
    await movement(scope, '200', '2026-12-06');
    await movement(scope, '-100', '2026-12-11');
    const financial = await orchestrator.calculateFinancialPerformance(
      request(scope.userId)
    );
    expect(financial.baselineNav).toEqual({
      date: prior,
      status: 'available',
      nav: '0'
    });
    const byDate = new Map(
      financial.performance.days.map((item) => [item.date, item])
    );
    for (const [date, nav, dailyPnl] of [
      [opening, '1000', '0'],
      [buy, '1000', '0'],
      [revalue, '1100', '100'],
      ['2026-12-06', '1300', '0'],
      ['2026-12-11', '1200', '0'],
      [end, '1200', '0']
    ]) {
      expect(byDate.get(date)).toMatchObject({
        nav: { status: 'available', nav },
        pnl: { status: 'available', dailyPnl }
      });
    }
    expect(
      financial.externalFlows.filter(
        ({ externalNetFlows }) => externalNetFlows !== '0'
      )
    ).toEqual([
      { date: opening, externalNetFlows: '1000' },
      { date: '2026-12-06', externalNetFlows: '200' },
      { date: '2026-12-11', externalNetFlows: '-100' }
    ]);
    const mwr = calculateMwrFromDailyNav(financial);
    expect(mwr.status).toBe('CALCULATED');
    if (mwr.status !== 'CALCULATED') throw new Error('Expected calculated MWR');
    // Independent terminal-value bisection oracle for the original fixture.
    expect(mwr.periodReturn).toBeCloseTo(0.097829135982, 8);
    expect(mwr.annualizedReturn).toBeCloseTo(1.899676320466, 8);
    const chart = calculatePortfolioMwrDualChart(financial, [end]);
    expect(chart.status).toBe('HANDLED');
    if (chart.status !== 'HANDLED')
      throw new Error('Expected patrimonial chart');
    expect(chart.points[0].withCurrencyEffect).toBeCloseTo(mwr.periodReturn, 8);
    expect(chart.points[0].withoutCurrencyEffect).toBeCloseTo(
      mwr.periodReturn,
      8
    );
  }, 30000);
});
