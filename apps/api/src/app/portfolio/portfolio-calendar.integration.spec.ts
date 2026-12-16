import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { BadRequestException } from '@nestjs/common';

import { MwrPortfolioCalculator } from './calculator/mwr/portfolio-calculator';
import { PortfolioService } from './portfolio.service';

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
