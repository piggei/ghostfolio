import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrDualChart } from './portfolio-mwr-dual-chart';

function fixture(): DailyNavFinancialResult {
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

function withCurrencyData(): DailyNavFinancialResult {
  const financial = fixture();

  financial.currencyData = {
    referenceDate: financial.baselineNav.date,
    referenceRates: { EUR: '1' },
    certification: financial.performance.days.map(({ date }) => ({
      date,
      status: 'VERIFIED'
    })),
    days: [
      {
        date: financial.baselineNav.date,
        securities: [],
        cash: [{ currency: 'EUR', amount: '1000' }],
        externalFlows: null
      },
      ...financial.performance.days.map(({ date, nav }, index) => ({
        date,
        securities: [],
        cash:
          nav.status === 'available'
            ? [{ currency: 'EUR', amount: nav.nav }]
            : null,
        externalFlows: [
          {
            currency: 'EUR',
            amount: financial.externalFlows[index].externalNetFlows!
          }
        ],
        fxAdjustment: '0'
      }))
    ]
  };

  return financial;
}

function calculate(financial = withCurrencyData()) {
  const dates = financial.performance.days.map(({ date }) => date);

  const result = calculatePortfolioMwrDualChart(financial, dates);

  if (result.status !== 'HANDLED') {
    throw new Error('Expected handled patrimonial MWR');
  }

  return result.points;
}

describe('Portfolio MWR dual historical chart', () => {
  it('preserves identical returns in the base currency', () => {
    const points = calculate();

    expect(points).toHaveLength(4);

    for (const point of points) {
      expect(point.withCurrencyEffect).not.toBeNull();
      expect(point.withoutCurrencyEffect).toBe(point.withCurrencyEffect);
    }
  });

  it('retains the annualized roots from the same calculation without annualizing a rounded period return', () => {
    const [point] = calculate();
    expect(point.withCurrencyEffect).toBeCloseTo(0.01, 10);
    expect(point.annualizedWithCurrencyEffect).toBeCloseTo(1.01 ** 365 - 1, 7);
    expect(point.annualizedWithoutCurrencyEffect).toBe(
      point.annualizedWithCurrencyEffect
    );
    const [uncertified] = calculate(fixture());
    expect(uncertified.annualizedWithCurrencyEffect).toBe(
      point.annualizedWithCurrencyEffect
    );
    expect(uncertified.annualizedWithoutCurrencyEffect).toBeNull();
  });

  it('separates currency appreciation from investment return', () => {
    const financial = withCurrencyData();

    financial.currencyData!.referenceRates.USD = '1';

    financial.currencyData!.days[0].cash = [
      { currency: 'USD', amount: '1000' }
    ];

    financial.currencyData!.days[1].cash = [
      { currency: 'USD', amount: '1000' }
    ];

    const point = calculate(financial)[0];

    expect(point.withCurrencyEffect).toBeCloseTo(0.01, 10);
    expect(point.withoutCurrencyEffect).toBeCloseTo(0, 10);
  });

  it('preserves actual returns without currency acquisition', () => {
    const financial = fixture();

    for (const point of calculate(financial)) {
      expect(point.withCurrencyEffect).not.toBeNull();
      expect(point.withoutCurrencyEffect).toBeNull();
    }
  });

  it('preserves actual returns without certification', () => {
    const financial = withCurrencyData();

    delete financial.currencyData!.certification;

    for (const point of calculate(financial)) {
      expect(point.withCurrencyEffect).not.toBeNull();
      expect(point.withoutCurrencyEffect).toBeNull();
    }
  });

  it('rejects an inconsistent currency baseline', () => {
    const financial = withCurrencyData();

    financial.currencyData!.referenceDate = '2025-12-31';

    expect(
      calculate(financial).every(
        (point) => point.withoutCurrencyEffect === null
      )
    ).toBe(true);
  });

  it('does not recover after an unsupported conversion', () => {
    const financial = withCurrencyData();

    financial.currencyData!.certification![1].status = 'CROSS_CURRENCY';

    const points = calculate(financial);

    expect(points[0].withoutCurrencyEffect).not.toBeNull();

    for (const point of points.slice(1)) {
      expect(point.withCurrencyEffect).not.toBeNull();
      expect(point.withoutCurrencyEffect).toBeNull();
    }
  });

  it('preserves missing constant-currency valuations', () => {
    const financial = withCurrencyData();

    financial.currencyData!.days[1].cash = null;

    const point = calculate(financial)[0];

    expect(point.withCurrencyEffect).not.toBeNull();
    expect(point.withoutCurrencyEffect).toBeNull();
  });

  it('preserves missing reference exchange rates', () => {
    const financial = withCurrencyData();

    financial.currencyData!.days[1].cash = [
      { currency: 'CHF', amount: '1000' }
    ];

    expect(calculate(financial)[0].withoutCurrencyEffect).toBeNull();
  });

  it('preserves missing external flow coverage cumulatively', () => {
    const financial = withCurrencyData();

    financial.currencyData!.days[2].externalFlows = null;

    const points = calculate(financial);

    expect(points[0].withoutCurrencyEffect).not.toBeNull();

    for (const point of points.slice(1)) {
      expect(point.withoutCurrencyEffect).toBeNull();
    }
  });

  it('rejects duplicate currency observations', () => {
    const financial = withCurrencyData();

    financial.currencyData!.days.push(financial.currencyData!.days[1]);

    expect(
      calculate(financial).every(
        (point) => point.withoutCurrencyEffect === null
      )
    ).toBe(true);
  });

  it('rejects duplicate certification observations', () => {
    const financial = withCurrencyData();

    financial.currencyData!.certification!.push(
      financial.currencyData!.certification![0]
    );

    expect(
      calculate(financial).every(
        (point) => point.withoutCurrencyEffect === null
      )
    ).toBe(true);
  });

  it('preserves the requested chart ordering', () => {
    const financial = withCurrencyData();

    const dates = financial.performance.days.map(({ date }) => date).reverse();

    const result = calculatePortfolioMwrDualChart(financial, dates);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points.map(({ date }) => date)).toEqual(dates);
    }
  });

  it('preserves explicit legacy compatibility', () => {
    const financial = withCurrencyData();

    financial.mwrPerimeter = { status: 'LEGACY' };

    expect(calculatePortfolioMwrDualChart(financial, ['2026-01-02'])).toEqual({
      status: 'LEGACY'
    });
  });

  it('preserves an empty chart request', () => {
    expect(calculatePortfolioMwrDualChart(withCurrencyData(), [])).toEqual({
      status: 'HANDLED',
      points: []
    });
  });

  it('does not mutate the original financial acquisition', () => {
    const financial = withCurrencyData();
    const before = JSON.stringify(financial);

    calculate(financial);

    expect(JSON.stringify(financial)).toBe(before);
  });
});
