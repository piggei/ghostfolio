import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { BadRequestException } from '@nestjs/common';

import { MwrPortfolioCalculator } from '../../../services/portfolio/calculator/mwr/portfolio-calculator';
import type { DailyNavFinancialResult } from '../../../services/portfolio/daily-nav-orchestrator.service';
import { PortfolioService } from '../../../services/portfolio/portfolio.service';

function financialFixture(): DailyNavFinancialResult {
  return {
    mwrPerimeter: { status: 'CERTIFIED' },
    baselineNav: {
      date: '2026-01-01',
      status: 'available',
      nav: '1000'
    },
    accounts: [
      {
        accountId: 'managed-account',
        source: 'managed',
        included: true
      }
    ],
    externalFlows: [
      { date: '2026-01-02', externalNetFlows: '0' },
      { date: '2026-01-03', externalNetFlows: '500' },
      { date: '2026-01-04', externalNetFlows: '0' },
      { date: '2026-01-05', externalNetFlows: '-300' }
    ],
    performance: {
      userId: 'test-user',
      baseCurrency: 'EUR',
      startDate: '2026-01-02',
      endDate: '2026-01-05',
      maxAgeDays: 7,
      days: [
        ['2026-01-02', '1010', '10'],
        ['2026-01-03', '1510', '0'],
        ['2026-01-04', '1525.1', '15.1'],
        ['2026-01-05', '1225.1', '0']
      ].map(([date, nav, dailyPnl]) => ({
        date,
        nav: {
          date,
          status: 'available' as const,
          nav
        },
        pnl: {
          status: 'available' as const,
          dailyPnl
        }
      }))
    }
  };
}

describe('Portfolio calendar performance service integration', () => {
  const userId = 'synthetic-user';

  const civilDate = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  };
  const period = (startDate: string, endDate = startDate) => ({
    startDate,
    endDate
  });

  const setup = ({
    dates = ['2026-01-01', '2026-01-02', '2026-01-03'],
    method = PerformanceCalculationType.ROAI,
    hasErrors = false
  }: {
    dates?: string[];
    method?: PerformanceCalculationType;
    hasErrors?: boolean;
  } = {}) => {
    const getPerformance = jest.fn(
      async ({ start, end }: { start: Date; end: Date }) => ({
        chart: [
          { date: civilDate(start) },
          {
            date: civilDate(end),
            netPerformanceInPercentageWithCurrencyEffect: 0.125
          }
        ]
      })
    );
    const getSnapshot = jest.fn(async () => ({
      hasErrors,
      historicalData: dates.map((date) => ({ date }))
    }));
    const getCalendarPeriodReturn = jest.fn<
      Promise<number | undefined>,
      [{ baselineDate: string; endDate: string }]
    >(async () => 0.01);

    const calculator =
      method === PerformanceCalculationType.MWR
        ? Object.assign(Object.create(MwrPortfolioCalculator.prototype), {
            getPerformance,
            getSnapshot,
            getCalendarPeriodReturn
          })
        : { getPerformance, getSnapshot };

    const calculateFinancialPerformance = jest.fn<
      Promise<DailyNavFinancialResult>,
      [unknown]
    >();

    calculateFinancialPerformance.mockResolvedValue({
      mwrPerimeter: { status: 'LEGACY' }
    } as DailyNavFinancialResult);

    const createCalculator = jest.fn(() => calculator);
    const getAccountBalanceItems = jest.fn(async () => []);
    const getActivitiesForPortfolioCalculator = jest.fn(async () => ({
      activities: [{ type: 'BUY' }]
    }));
    const getUser = jest.fn(async () => ({
      settings: {
        settings: { baseCurrency: 'EUR', performanceCalculationType: method }
      }
    }));
    // Exercise the actual service implementation with synthetic dependency results.
    // No database, market-data provider, HTTP session or private portfolio is needed.
    const service = Object.assign(Object.create(PortfolioService.prototype), {
      accountBalanceService: { getAccountBalanceItems },
      activitiesService: { getActivitiesForPortfolioCalculator },
      calculatorFactory: { createCalculator },
      dailyNavOrchestratorService: {
        calculateFinancialPerformance
      },
      userService: { user: getUser }
    }) as PortfolioService;

    // The configured methodology and currency are normally resolved from user settings.
    Object.assign(service, {
      getUserPerformanceCalculationType: () => method,
      getUserCurrency: () => 'EUR'
    });

    return {
      service,
      createCalculator,
      calculateFinancialPerformance,
      getPerformance,
      getCalendarPeriodReturn,
      getSnapshot,
      getAccountBalanceItems,
      getActivitiesForPortfolioCalculator
    };
  };

  it('reuses one calculator and calculates each period from the previous calendar day', async () => {
    const { service, createCalculator, getPerformance, getSnapshot } = setup();
    const results = await service.getCalendarPerformancePercentages({
      userId,
      periods: [period('2026-01-02'), period('2026-01-03')]
    });

    expect(results).toEqual([
      { ...period('2026-01-02'), percentage: 12.5 },
      { ...period('2026-01-03'), percentage: 12.5 }
    ]);
    expect(createCalculator).toHaveBeenCalledTimes(1);
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(getPerformance).toHaveBeenCalledTimes(2);
    expect(
      getPerformance.mock.calls.map(([dates]) => [
        civilDate(dates.start),
        civilDate(dates.end)
      ])
    ).toEqual([
      ['2026-01-01', '2026-01-02'],
      ['2026-01-02', '2026-01-03']
    ]);
  });

  it('does not calculate a percentage if the baseline or endpoint is missing', async () => {
    const { service, getPerformance } = setup({ dates: ['2026-01-02'] });
    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02'), period('2026-01-03')]
      })
    ).toEqual([period('2026-01-02'), period('2026-01-03')]);
    expect(getPerformance).not.toHaveBeenCalled();
  });

  it('does not return synthetic percentages when the snapshot contains errors', async () => {
    const { service, getPerformance } = setup({ hasErrors: true });
    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([period('2026-01-02')]);
    expect(getPerformance).not.toHaveBeenCalled();
  });

  it.each([
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.TWR
  ])('uses the configured methodology %s', async (method) => {
    const { service, createCalculator } = setup({ method });

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([{ ...period('2026-01-02'), percentage: 12.5 }]);

    expect(createCalculator).toHaveBeenCalledWith(
      expect.objectContaining({
        calculationType: method
      })
    );
  });

  it('uses patrimonial MWR for certified portfolios', async () => {
    const {
      service,
      calculateFinancialPerformance,
      createCalculator,
      getAccountBalanceItems,
      getActivitiesForPortfolioCalculator
    } = setup({ method: PerformanceCalculationType.MWR });

    calculateFinancialPerformance.mockResolvedValue(financialFixture());

    const periods = [
      period('2026-01-02'),
      period('2026-01-03'),
      period('2026-01-04'),
      period('2026-01-05')
    ];

    const results = await service.getCalendarPerformancePercentages({
      userId,
      periods
    });

    expect(results).toHaveLength(4);

    const expected = [1, 0, 1, 0];

    results.forEach((result, index) => {
      expect(result.percentage).toBeCloseTo(expected[index], 8);
    });

    expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

    expect(calculateFinancialPerformance).toHaveBeenCalledWith({
      userId,
      baseCurrency: 'EUR',
      startDate: '2026-01-02',
      endDate: '2026-01-05'
    });

    expect(createCalculator).not.toHaveBeenCalled();
    expect(getAccountBalanceItems).not.toHaveBeenCalled();
    expect(getActivitiesForPortfolioCalculator).not.toHaveBeenCalled();
  });

  it('does not fall back when managed external flows are missing', async () => {
    const { service, calculateFinancialPerformance, createCalculator } = setup({
      method: PerformanceCalculationType.MWR
    });

    const financial = financialFixture();

    financial.externalFlows[1].externalNetFlows = null;

    calculateFinancialPerformance.mockResolvedValue(financial);

    const results = await service.getCalendarPerformancePercentages({
      userId,
      periods: [period('2026-01-02'), period('2026-01-03')]
    });

    expect(results[0].percentage).toBeCloseTo(1, 8);

    expect(results[1]).toEqual(period('2026-01-03'));

    expect(createCalculator).not.toHaveBeenCalled();
  });

  it('does not silently fall back for mixed portfolios', async () => {
    const { service, calculateFinancialPerformance, createCalculator } = setup({
      method: PerformanceCalculationType.MWR
    });

    const financial = financialFixture();

    financial.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'MIXED_CASH'
    };

    calculateFinancialPerformance.mockResolvedValue(financial);

    const periods = [period('2026-01-02'), period('2026-01-03')];

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods
      })
    ).toEqual(periods);

    expect(createCalculator).not.toHaveBeenCalled();
  });

  it.each([
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.TWR
  ])('does not invoke Daily NAV for %s', async (method) => {
    const { service, calculateFinancialPerformance, createCalculator } = setup({
      method
    });

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([{ ...period('2026-01-02'), percentage: 12.5 }]);

    expect(calculateFinancialPerformance).not.toHaveBeenCalled();

    expect(createCalculator).toHaveBeenCalledTimes(1);
  });

  it('preserves explicit legacy MWR compatibility', async () => {
    const {
      service,
      calculateFinancialPerformance,
      createCalculator,
      getCalendarPeriodReturn
    } = setup({ method: PerformanceCalculationType.MWR });

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([{ ...period('2026-01-02'), percentage: 1 }]);

    expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

    expect(createCalculator).toHaveBeenCalledTimes(1);

    expect(getCalendarPeriodReturn).toHaveBeenCalledTimes(1);
  });

  it('uses the dedicated MWR period return', async () => {
    const {
      service,
      createCalculator,
      getPerformance,
      getCalendarPeriodReturn
    } = setup({ method: PerformanceCalculationType.MWR });

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([{ ...period('2026-01-02'), percentage: 1 }]);

    expect(createCalculator).toHaveBeenCalledTimes(1);
    expect(getPerformance).not.toHaveBeenCalled();
    expect(getCalendarPeriodReturn).toHaveBeenCalledWith({
      baselineDate: '2026-01-01',
      endDate: '2026-01-02'
    });
  });

  it.each([undefined, NaN, Infinity])(
    'does not expose an unavailable MWR result: %s',
    async (value) => {
      const { service, getCalendarPeriodReturn } = setup({
        method: PerformanceCalculationType.MWR
      });

      getCalendarPeriodReturn.mockResolvedValue(value);

      expect(
        await service.getCalendarPerformancePercentages({
          userId,
          periods: [period('2026-01-02')]
        })
      ).toEqual([period('2026-01-02')]);
    }
  );

  it('preserves a genuine zero MWR return', async () => {
    const { service, getCalendarPeriodReturn } = setup({
      method: PerformanceCalculationType.MWR
    });

    getCalendarPeriodReturn.mockResolvedValue(0);

    expect(
      await service.getCalendarPerformancePercentages({
        userId,
        periods: [period('2026-01-02')]
      })
    ).toEqual([{ ...period('2026-01-02'), percentage: 0 }]);
  });

  it('rejects inverted, future, malformed, or excessive batches before fetching data', async () => {
    const { service, getAccountBalanceItems } = setup();
    const invalid = [
      [period('2026-01-03', '2026-01-02')],
      [period('2026-13-01')],
      [period('2099-01-02')],
      Array.from({ length: 56 }, () => period('2026-01-02'))
    ];
    for (const periods of invalid) {
      await expect(
        service.getCalendarPerformancePercentages({ userId, periods })
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(getAccountBalanceItems).not.toHaveBeenCalled();
  });
});
