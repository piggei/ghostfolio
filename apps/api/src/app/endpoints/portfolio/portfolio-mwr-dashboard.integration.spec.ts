import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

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
      {
        date: '2026-01-02',
        externalNetFlows: '0'
      }
    ],
    performance: {
      userId: 'synthetic-user',
      baseCurrency: 'EUR',
      startDate: '2026-01-02',
      endDate: '2026-01-02',
      maxAgeDays: 7,
      days: [
        {
          date: '2026-01-02',
          nav: {
            date: '2026-01-02',
            status: 'available',
            nav: '1010'
          },
          pnl: {
            status: 'available',
            dailyPnl: '10'
          }
        }
      ]
    },
    currencyData: {
      referenceDate: '2026-01-01',
      referenceRates: { EUR: '1' },
      certification: [
        {
          date: '2026-01-02',
          status: 'VERIFIED'
        }
      ],
      days: [
        {
          date: '2026-01-01',
          securities: [],
          cash: [{ currency: 'EUR', amount: '1000' }],
          externalFlows: null
        },
        {
          date: '2026-01-02',
          securities: [],
          cash: [{ currency: 'EUR', amount: '1010' }],
          externalFlows: [],
          fxAdjustment: '0'
        }
      ]
    }
  };
}

describe('Patrimonial MWR dashboard integration', () => {
  const userId = 'synthetic-user';

  const chart = [
    {
      date: '2026-01-01',
      netPerformance: 0,
      netPerformanceWithCurrencyEffect: 0,
      netPerformanceInPercentage: 0,
      netPerformanceInPercentageWithCurrencyEffect: 0,
      netWorth: 1000,
      totalInvestment: 1000,
      totalInvestmentValueWithCurrencyEffect: 1000,
      totalCashInBaseCurrency: 1000,
      valueWithCurrencyEffect: 0
    },
    {
      date: '2026-01-02',
      netPerformance: 10,
      netPerformanceWithCurrencyEffect: 10,
      netPerformanceInPercentage: 0.75,
      netPerformanceInPercentageWithCurrencyEffect: 0.8,
      netWorth: 1010,
      totalInvestment: 1000,
      totalInvestmentValueWithCurrencyEffect: 1000,
      totalCashInBaseCurrency: 1010,
      valueWithCurrencyEffect: 0
    }
  ];

  function setup(
    method = PerformanceCalculationType.MWR,
    financial = financialFixture()
  ) {
    const getPerformance = jest.fn(async () => ({
      chart: chart.map((item) => ({ ...item }))
    }));

    const getSnapshot = jest.fn(async () => ({
      errors: [],
      hasErrors: false,
      historicalData: chart
    }));

    const calculateFinancialPerformance = jest.fn(async (_request: unknown) => {
      void _request;
      return financial;
    });

    const calculateSessionInterval = jest.fn(
      (_startDate: string, _endDate: string) => {
        void _startDate;
        void _endDate;
        return financial;
      }
    );

    const createFinancialSession = jest.fn(async (_request: unknown) => {
      void _request;
      return { calculate: calculateSessionInterval };
    });

    const service = Object.assign(Object.create(PortfolioService.prototype), {
      accountBalanceService: {
        getAccountBalanceItems: jest.fn(async () => [])
      },
      activitiesService: {
        getActivitiesForPortfolioCalculator: jest.fn(async () => ({
          activities: [{ type: 'BUY' }]
        }))
      },
      calculatorFactory: {
        createCalculator: jest.fn(() => ({
          getPerformance,
          getSnapshot
        }))
      },
      dailyNavOrchestratorService: {
        calculateFinancialPerformance,
        createFinancialSession
      },
      userService: {
        user: jest.fn(async () => ({
          settings: {
            settings: {
              baseCurrency: 'EUR',
              performanceCalculationType: method
            }
          }
        }))
      },
      getUserPerformanceCalculationType: () => method,
      getUserCurrency: () => 'EUR'
    }) as PortfolioService;

    return {
      service,
      getPerformance,
      calculateFinancialPerformance,
      createFinancialSession,
      calculateSessionInterval,
      getSnapshot
    };
  }

  const request = {
    dateRange: 'max' as const,
    userId
  };

  it('activates the actual patrimonial MWR', async () => {
    const { service, calculateFinancialPerformance } = setup();

    const result = await service.getPerformance(request);

    expect(result.performance).toMatchObject({
      calculationMode: 'PATRIMONIAL',
      returnTimeBasis: 'PERIOD'
    });
    expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

    expect(calculateFinancialPerformance).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        baseCurrency: 'EUR',
        startDate: '2026-01-02',
        endDate: '2026-01-02',
        includeCurrencyData: true
      })
    );

    expect(
      result.chart[1].netPerformanceInPercentageWithCurrencyEffect
    ).toBeCloseTo(0.01, 10);

    expect(result.chart[1].netPerformanceInPercentage).toBeCloseTo(0.01, 10);

    expect(result.performance.netPerformancePercentageWithCurrencyEffect).toBe(
      result.chart[1].netPerformanceInPercentageWithCurrencyEffect
    );

    expect(result.performance.netPerformancePercentage).toBe(
      result.chart[1].netPerformanceInPercentage
    );
  });

  it('keeps annualized MWR roots internal and preserves the public period return', async () => {
    const { service } = setup();
    const internal = service as unknown as {
      calculatePerformance: (request: {
        userId: string;
        dateRange: 'max';
      }) => Promise<{
        response: Awaited<ReturnType<PortfolioService['getPerformance']>>;
        mwrAnnualized?: {
          withoutCurrencyEffect: number | null;
          withCurrencyEffect: number | null;
        };
      }>;
    };
    const calculated = await internal.calculatePerformance(request);
    expect(calculated.mwrAnnualized?.withCurrencyEffect).toBeCloseTo(
      1.01 ** 365 - 1,
      7
    );
    expect(calculated.mwrAnnualized?.withoutCurrencyEffect).toBe(
      calculated.mwrAnnualized?.withCurrencyEffect
    );
    const result = await service.getPerformance(request);
    expect(result).toEqual(calculated.response);
    expect(result).not.toHaveProperty('mwrAnnualized');
    expect(result.performance.netPerformancePercentage).toBeCloseTo(0.01, 10);
  });

  it('keeps the existing legacy XIRR as the summary annualized value', async () => {
    const financial = financialFixture();
    financial.mwrPerimeter = { status: 'LEGACY' };
    const { service } = setup(PerformanceCalculationType.MWR, financial);
    const internal = service as unknown as {
      calculatePerformance: (request: {
        userId: string;
        dateRange: 'max';
      }) => Promise<{
        mwrAnnualized?: {
          withoutCurrencyEffect: number | null;
          withCurrencyEffect: number | null;
        };
      }>;
    };
    expect(
      (await internal.calculatePerformance(request)).mwrAnnualized
    ).toEqual({ withoutCurrencyEffect: 0.75, withCurrencyEffect: 0.8 });
  });

  it('does not claim certification for an unsupported perimeter', async () => {
    const financial = financialFixture();
    financial.mwrPerimeter = { status: 'UNSUPPORTED', reason: 'MIXED_CASH' };
    const { service } = setup(PerformanceCalculationType.MWR, financial);
    const result = await service.getPerformance(request);
    expect(result.performance).toMatchObject({
      calculationMode: 'UNAVAILABLE',
      returnTimeBasis: 'UNAVAILABLE'
    });
    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeNull();
  });

  it('preserves all monetary performance fields', async () => {
    const { service } = setup();

    const result = await service.getPerformance(request);

    expect(result.chart[1].netPerformance).toBe(10);
    expect(result.performance.netPerformance).toBe(10);
    expect(result.performance.netPerformanceWithCurrencyEffect).toBe(10);
    expect(result.performance.currentNetWorth).toBe(1010);
    expect(result.performance.totalInvestment).toBe(1000);
    expect(result.performance.totalCashInBaseCurrency).toBe(1010);
  });

  it('preserves the opening observation as unavailable', async () => {
    const { service } = setup();

    const result = await service.getPerformance(request);

    expect(result.chart[0].netPerformanceInPercentage).toBeNull();

    expect(
      result.chart[0].netPerformanceInPercentageWithCurrencyEffect
    ).toBeNull();
  });

  it('preserves actual MWR without certified currency data', async () => {
    const financial = financialFixture();

    delete financial.currencyData;

    const { service } = setup(PerformanceCalculationType.MWR, financial);

    const result = await service.getPerformance(request);

    expect(result.performance.netPerformancePercentage).toBeNull();

    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeCloseTo(0.01, 10);
  });

  it('does not replace unavailable actual MWR with zero', async () => {
    const financial = financialFixture();

    financial.externalFlows[0].externalNetFlows = null;

    const { service } = setup(PerformanceCalculationType.MWR, financial);

    const result = await service.getPerformance(request);

    expect(result.performance.netPerformancePercentage).toBeNull();

    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeNull();

    expect(result.performance.netPerformance).toBe(10);
  });

  it('preserves explicit legacy compatibility', async () => {
    const financial = financialFixture();

    financial.mwrPerimeter = { status: 'LEGACY' };

    const { service } = setup(PerformanceCalculationType.MWR, financial);

    const result = await service.getPerformance(request);

    expect(result.chart).toEqual(chart);
    expect(result.performance).toMatchObject({
      calculationMode: 'LEGACY',
      returnTimeBasis: 'ANNUALIZED'
    });
    expect(
      JSON.parse(JSON.stringify(result)).performance
        .netPerformanceWithCurrencyEffect
    ).toBe(10);
    expect(result.performance.netPerformancePercentageWithCurrencyEffect).toBe(
      0.8
    );
  });

  it.each([
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.TWR
  ])('does not alter methodology %s', async (method) => {
    const { service, calculateFinancialPerformance } = setup(method);

    const result = await service.getPerformance(request);

    expect(result.chart).toEqual(chart);
    expect(calculateFinancialPerformance).not.toHaveBeenCalled();
    expect(result.performance).toMatchObject({
      calculationMode: 'LEGACY',
      returnTimeBasis: 'PERIOD'
    });
  });

  it('does not silently ignore unsupported asset filters', async () => {
    const { service, calculateFinancialPerformance } = setup();

    const result = await service.getPerformance({
      ...request,
      filters: [{ type: 'SYMBOL', id: 'TEST' }]
    });

    expect(calculateFinancialPerformance).not.toHaveBeenCalled();

    expect(result.performance.netPerformancePercentage).toBeNull();

    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeNull();
  });

  it('preserves the selected account perimeter', async () => {
    const { service, calculateFinancialPerformance } = setup();

    await service.getPerformance({
      ...request,
      filters: [{ type: 'ACCOUNT', id: 'managed-account' }]
    });

    expect(calculateFinancialPerformance).toHaveBeenCalledWith(
      expect.objectContaining({
        accountIds: ['managed-account']
      })
    );
  });

  it('calculates the annual return independently', async () => {
    const {
      service,
      calculateFinancialPerformance,
      createFinancialSession,
      calculateSessionInterval
    } = setup();

    const result = await service.getPerformance({
      ...request,
      groupBy: 'year'
    });

    expect(calculateFinancialPerformance).not.toHaveBeenCalled();

    expect(createFinancialSession).toHaveBeenCalledTimes(1);

    expect(createFinancialSession).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: '2026-01-02',
        endDate: '2026-01-02',
        includeCurrencyData: true
      })
    );

    expect(calculateSessionInterval.mock.calls).toEqual([
      ['2026-01-02', '2026-01-02'],
      ['2026-01-02', '2026-01-02']
    ]);

    expect(result.chart).toHaveLength(1);
    expect(result.chart[0].date).toBe('2026-01-01');

    expect(
      result.chart[0].netPerformanceInPercentageWithCurrencyEffect
    ).toBeCloseTo(0.01, 10);

    expect(result.chart[0].netPerformanceInPercentage).toBeCloseTo(0.01, 10);

    expect(result.chart[0].netPerformance).toBe(10);
  });

  it('preserves a genuine zero return', async () => {
    const financial = financialFixture();

    const day = financial.performance.days[0];

    day.nav = {
      date: day.date,
      status: 'available',
      nav: '1000'
    };

    day.pnl = {
      status: 'available',
      dailyPnl: '0'
    };

    financial.currencyData!.days[1].cash = [
      { currency: 'EUR', amount: '1000' }
    ];

    const { service } = setup(PerformanceCalculationType.MWR, financial);

    const result = await service.getPerformance(request);

    expect(result.performance.netPerformancePercentage).toBe(0);

    expect(result.performance.netPerformancePercentageWithCurrencyEffect).toBe(
      0
    );
  });

  it('does not report an empty MWR chart as zero', async () => {
    const { service, getPerformance, calculateFinancialPerformance } = setup();

    getPerformance.mockResolvedValue({ chart: [] });

    const result = await service.getPerformance(request);

    expect(result.chart).toEqual([]);
    expect(result.performance.netPerformancePercentage).toBeNull();
    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeNull();

    expect(calculateFinancialPerformance).not.toHaveBeenCalled();
  });

  it('preserves the latest monetary values of an expired snapshot', async () => {
    const { service, getPerformance, getSnapshot } = setup();

    getPerformance.mockResolvedValue({ chart: [] });

    getSnapshot.mockResolvedValue({
      errors: [],
      hasErrors: false,
      historicalData: [
        {
          ...chart[1],
          date: '2000-01-01'
        }
      ]
    });

    const result = await service.getPerformance({
      ...request,
      dateRange: 'ytd'
    });

    expect(result.performance.currentNetWorth).toBe(1010);
    expect(result.performance.totalInvestment).toBe(1000);
    expect(result.performance.netPerformancePercentage).toBeNull();
    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeNull();
  });

  it.each([
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.TWR
  ])('preserves empty chart compatibility for %s', async (method) => {
    const { service, getPerformance } = setup(method);

    getPerformance.mockResolvedValue({ chart: [] });

    const result = await service.getPerformance(request);

    expect(result.performance.netPerformancePercentage).toBe(0);
    expect(result.performance.netPerformancePercentageWithCurrencyEffect).toBe(
      0
    );
  });

  it('calculates independent partial and full annual intervals', async () => {
    const {
      service,
      getPerformance,
      calculateFinancialPerformance,
      createFinancialSession,
      calculateSessionInterval
    } = setup();

    const observations = [
      { date: '2024-06-30', nav: 1000 },
      { date: '2024-12-31', nav: 1100 },
      { date: '2025-12-31', nav: 990 },
      { date: '2026-06-30', nav: 1188 }
    ];

    getPerformance.mockResolvedValue({
      chart: observations.map(({ date, nav }) => ({
        ...chart[1],
        date,
        netWorth: nav,
        netPerformance: nav - 1000,
        netPerformanceWithCurrencyEffect: nav - 1000,
        netPerformanceInPercentage: 0.75,
        netPerformanceInPercentageWithCurrencyEffect: 0.8
      }))
    });

    function acquisition(
      startDate: string,
      endDate: string
    ): DailyNavFinancialResult {
      const result = financialFixture();

      const openingDate = new Date(`${startDate}T00:00:00.000Z`);

      openingDate.setUTCDate(openingDate.getUTCDate() - 1);

      const baselineDate = openingDate.toISOString().slice(0, 10);

      function valueAt(date: string): string {
        const observation = [...observations]
          .reverse()
          .find((item) => item.date <= date);

        if (!observation) {
          throw new Error(`Missing valuation for ${date}`);
        }

        return String(observation.nav);
      }

      result.baselineNav = {
        date: baselineDate,
        status: 'available',
        nav: valueAt(baselineDate)
      };

      result.performance.startDate = startDate;
      result.performance.endDate = endDate;
      result.performance.days = [];
      result.externalFlows = [];

      const currencyData = result.currencyData!;

      currencyData.referenceDate = baselineDate;
      currencyData.certification = [];
      currencyData.days = [
        {
          date: baselineDate,
          securities: [],
          cash: [
            {
              currency: 'EUR',
              amount: valueAt(baselineDate)
            }
          ],
          externalFlows: null
        }
      ];

      const cursor = new Date(`${startDate}T00:00:00.000Z`);

      while (cursor.toISOString().slice(0, 10) <= endDate) {
        const date = cursor.toISOString().slice(0, 10);
        const nav = valueAt(date);

        const previous = new Date(cursor);
        previous.setUTCDate(previous.getUTCDate() - 1);

        const previousNav = valueAt(previous.toISOString().slice(0, 10));

        result.performance.days.push({
          date,
          nav: {
            date,
            status: 'available',
            nav
          },
          pnl: {
            status: 'available',
            dailyPnl: String(Number(nav) - Number(previousNav))
          }
        });

        result.externalFlows.push({
          date,
          externalNetFlows: '0'
        });

        currencyData.certification.push({
          date,
          status: 'VERIFIED'
        });

        currencyData.days.push({
          date,
          securities: [],
          cash: [{ currency: 'EUR', amount: nav }],
          externalFlows: [],
          fxAdjustment: '0'
        });

        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }

      return result;
    }

    calculateSessionInterval.mockImplementation((startDate, endDate) =>
      acquisition(startDate, endDate)
    );

    const result = await service.getPerformance({
      ...request,
      groupBy: 'year'
    });

    expect(calculateFinancialPerformance).not.toHaveBeenCalled();

    expect(createFinancialSession).toHaveBeenCalledTimes(1);

    expect(createFinancialSession).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: '2024-07-01',
        endDate: '2026-06-30',
        includeCurrencyData: true
      })
    );

    const intervals = calculateSessionInterval.mock.calls.map(
      ([startDate, endDate]) => ({ startDate, endDate })
    );

    expect(intervals).toEqual([
      {
        startDate: '2024-07-01',
        endDate: '2026-06-30'
      },
      {
        startDate: '2024-07-01',
        endDate: '2024-12-31'
      },
      {
        startDate: '2025-01-01',
        endDate: '2025-12-31'
      },
      {
        startDate: '2026-01-01',
        endDate: '2026-06-30'
      }
    ]);

    expect(result.chart).toHaveLength(3);

    const expected = [0.1, -0.1, 0.2];

    result.chart.forEach((item, index) => {
      expect(item.netPerformanceInPercentageWithCurrencyEffect).toBeCloseTo(
        expected[index],
        10
      );

      expect(item.netPerformanceInPercentage).toBeCloseTo(expected[index], 10);
    });

    expect(result.performance.netPerformancePercentage).toBeCloseTo(0.188, 10);

    expect(
      result.performance.netPerformancePercentageWithCurrencyEffect
    ).toBeCloseTo(0.188, 10);
  });

  describe('Accounting interval consistency', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date(2026, 0, 2, 12, 0, 0));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it.each(['1d', 'max'])(
      'matches the calendar for accounting period %s',
      async (dateRange) => {
        const { service, calculateFinancialPerformance } = setup();

        const dashboard = await service.getPerformance({
          ...request,
          dateRange
        });

        const calendar = await service.getCalendarPerformancePercentages({
          userId,
          periods: [
            {
              startDate: '2026-01-02',
              endDate: '2026-01-02'
            }
          ]
        });

        expect(calendar).toHaveLength(1);

        expect(calendar[0].percentage).toBeCloseTo(1, 10);

        expect(
          dashboard.performance.netPerformancePercentageWithCurrencyEffect
        ).toBeCloseTo(0.01, 10);

        expect(calculateFinancialPerformance).toHaveBeenCalledTimes(2);

        for (const [input] of calculateFinancialPerformance.mock.calls) {
          expect(input).toEqual(
            expect.objectContaining({
              startDate: '2026-01-02',
              endDate: '2026-01-02'
            })
          );
        }
      }
    );
  });

  describe('Missing opening observations', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date(2026, 0, 2, 12, 0, 0));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('uses the requested baseline when the opening snapshot is missing', async () => {
      const { service, getPerformance, calculateFinancialPerformance } =
        setup();

      getPerformance.mockResolvedValue({
        chart: [{ ...chart[1] }]
      });

      const result = await service.getPerformance({
        ...request,
        dateRange: '1d'
      });

      expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

      expect(calculateFinancialPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2026-01-02',
          endDate: '2026-01-02'
        })
      );

      expect(result.chart).toHaveLength(1);

      expect(
        result.chart[0].netPerformanceInPercentageWithCurrencyEffect
      ).toBeCloseTo(0.01, 10);

      expect(result.performance.netPerformancePercentage).toBeCloseTo(0.01, 10);

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBeCloseTo(0.01, 10);
    });

    it('preserves an unavailable opening valuation', async () => {
      const financial = financialFixture();

      financial.baselineNav = {
        date: '2026-01-01',
        status: 'unavailable',
        nav: null,
        reason: 'missing_cash_balance'
      };

      const { service, getPerformance } = setup(
        PerformanceCalculationType.MWR,
        financial
      );

      getPerformance.mockResolvedValue({
        chart: [{ ...chart[1] }]
      });

      const result = await service.getPerformance({
        ...request,
        dateRange: '1d'
      });

      expect(result.performance.netPerformancePercentage).toBeNull();

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBeNull();
    });

    it('preserves annual grouping without an opening snapshot', async () => {
      const {
        service,
        getPerformance,
        calculateFinancialPerformance,
        createFinancialSession,
        calculateSessionInterval
      } = setup();

      getPerformance.mockResolvedValue({
        chart: [{ ...chart[1] }]
      });

      const result = await service.getPerformance({
        ...request,
        dateRange: '1d',
        groupBy: 'year'
      });

      expect(calculateFinancialPerformance).not.toHaveBeenCalled();

      expect(createFinancialSession).toHaveBeenCalledTimes(1);

      expect(calculateSessionInterval.mock.calls).toEqual([
        ['2026-01-02', '2026-01-02'],
        ['2026-01-02', '2026-01-02']
      ]);

      expect(result.chart).toHaveLength(1);

      expect(result.chart[0].date).toBe('2026-01-01');

      expect(
        result.chart[0].netPerformanceInPercentageWithCurrencyEffect
      ).toBeCloseTo(0.01, 10);
    });
  });

  describe('MAX accounting inception', () => {
    it('includes an activity preceding the first chart observation', async () => {
      const { service, calculateFinancialPerformance } = setup();

      Object.assign(service, {
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: [
              {
                type: 'BUY',
                date: new Date('2025-12-15T00:00:00.000Z')
              }
            ]
          }))
        }
      });

      await service.getPerformance(request);

      expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

      expect(calculateFinancialPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2025-12-15',
          endDate: '2026-01-02'
        })
      );
    });

    it('includes cash history preceding the first activity', async () => {
      const { service, calculateFinancialPerformance } = setup();

      Object.assign(service, {
        accountBalanceService: {
          getAccountBalanceItems: jest.fn(async () => [{ date: '2025-11-01' }])
        },
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: [
              {
                type: 'BUY',
                date: new Date('2025-12-15T00:00:00.000Z')
              }
            ]
          }))
        }
      });

      await service.getPerformance(request);

      expect(calculateFinancialPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2025-11-01',
          endDate: '2026-01-02'
        })
      );
    });

    it('includes the first activity on the first chart date', async () => {
      const { service, calculateFinancialPerformance } = setup();

      Object.assign(service, {
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: [
              {
                type: 'BUY',
                date: new Date('2026-01-01T00:00:00.000Z')
              }
            ]
          }))
        }
      });

      await service.getPerformance(request);

      expect(calculateFinancialPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2026-01-01',
          endDate: '2026-01-02'
        })
      );
    });

    it('does not report a completely empty portfolio as zero MWR', async () => {
      const { service, getPerformance, calculateFinancialPerformance } =
        setup();

      Object.assign(service, {
        accountBalanceService: {
          getAccountBalanceItems: jest.fn(async () => [])
        },
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: []
          }))
        }
      });

      const result = await service.getPerformance(request);

      expect(result.chart).toEqual([]);
      expect(result.performance.currentNetWorth).toBe(0);
      expect(result.performance.totalInvestment).toBe(0);
      expect(result.performance.netPerformancePercentage).toBeNull();

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBeNull();

      expect(getPerformance).not.toHaveBeenCalled();

      expect(calculateFinancialPerformance).not.toHaveBeenCalled();
    });

    it.each([
      PerformanceCalculationType.ROI,
      PerformanceCalculationType.ROAI,
      PerformanceCalculationType.TWR
    ])('preserves empty portfolio compatibility for %s', async (method) => {
      const { service, calculateFinancialPerformance } = setup(method);

      Object.assign(service, {
        accountBalanceService: {
          getAccountBalanceItems: jest.fn(async () => [])
        },
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: []
          }))
        }
      });

      const result = await service.getPerformance(request);

      expect(result.chart).toEqual([]);
      expect(result.performance.netPerformancePercentage).toBe(0);

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBe(0);

      expect(calculateFinancialPerformance).not.toHaveBeenCalled();
    });
  });

  describe('Capital boundary application consistency', () => {
    function totalLossFixture(): DailyNavFinancialResult {
      const financial = financialFixture();
      const day = financial.performance.days[0];

      day.nav = {
        date: day.date,
        status: 'available',
        nav: '0'
      };

      day.pnl = {
        status: 'available',
        dailyPnl: '-1000'
      };

      financial.currencyData!.days[1].cash = [{ currency: 'EUR', amount: '0' }];

      return financial;
    }

    it('propagates total capital loss to the dashboard', async () => {
      const { service, getPerformance } = setup(
        PerformanceCalculationType.MWR,
        totalLossFixture()
      );

      getPerformance.mockResolvedValue({
        chart: [
          { ...chart[0] },
          {
            ...chart[1],
            netWorth: 0,
            totalCashInBaseCurrency: 0,
            netPerformance: -1000,
            netPerformanceWithCurrencyEffect: -1000
          }
        ]
      });

      const result = await service.getPerformance(request);

      expect(result.performance.netPerformancePercentage).toBe(-1);

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBe(-1);

      expect(result.chart[1].netPerformanceInPercentage).toBe(-1);

      expect(result.chart[1].netPerformanceInPercentageWithCurrencyEffect).toBe(
        -1
      );

      expect(result.performance.currentNetWorth).toBe(0);
      expect(result.performance.netPerformance).toBe(-1000);
    });

    it('preserves total loss across annual and calendar returns', async () => {
      const { service } = setup(
        PerformanceCalculationType.MWR,
        totalLossFixture()
      );

      const annual = await service.getPerformance({
        ...request,
        groupBy: 'year'
      });

      const calendar = await service.getCalendarPerformancePercentages({
        userId,
        periods: [
          {
            startDate: '2026-01-02',
            endDate: '2026-01-02'
          }
        ]
      });

      expect(annual.chart).toHaveLength(1);

      expect(annual.chart[0].netPerformanceInPercentage).toBe(-1);

      expect(annual.chart[0].netPerformanceInPercentageWithCurrencyEffect).toBe(
        -1
      );

      expect(calendar).toHaveLength(1);
      expect(calendar[0].percentage).toBe(-100);
    });

    it('calculates the return of a cash-only portfolio', async () => {
      const { service, calculateFinancialPerformance } = setup();

      Object.assign(service, {
        accountBalanceService: {
          getAccountBalanceItems: jest.fn(async () => [
            {
              date: '2026-01-02',
              balance: 1010
            }
          ])
        },
        activitiesService: {
          getActivitiesForPortfolioCalculator: jest.fn(async () => ({
            activities: []
          }))
        }
      });

      const result = await service.getPerformance(request);

      expect(calculateFinancialPerformance).toHaveBeenCalledTimes(1);

      expect(result.performance.netPerformancePercentage).toBeCloseTo(0.01, 10);

      expect(
        result.performance.netPerformancePercentageWithCurrencyEffect
      ).toBeCloseTo(0.01, 10);

      expect(result.performance.currentNetWorth).toBe(1010);
    });
  });
});
