import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrChart } from './portfolio-mwr-chart';
import { calculateMwrPeriods } from './portfolio-mwr-periods';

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

describe('Patrimonial MWR historical chart', () => {
  it.each([
    'original',
    'zero-flows',
    'missing-flow',
    'missing-nav',
    'unordered-flows',
    'duplicate-flows',
    'incomplete-flows',
    'reverse-dates',
    'zero-opening',
    'zero-closing',
    'terminal-flow-cancellation',
    'negative-opening',
    'multiple-root-candidate'
  ])('matches the reference implementation: %s', (scenario) => {
    const financial = fixture();

    const dates = financial.performance.days.map(({ date }) => date);

    switch (scenario) {
      case 'zero-flows':
        financial.externalFlows.forEach((flow) => {
          flow.externalNetFlows = '0';
        });
        break;

      case 'missing-flow':
        financial.externalFlows[1].externalNetFlows = null;
        break;

      case 'missing-nav':
        financial.performance.days[1].nav = {
          date: dates[1],
          status: 'unavailable',
          nav: null,
          reason: 'missing_securities_valuation'
        };
        break;

      case 'unordered-flows':
        financial.externalFlows.reverse();
        break;

      case 'duplicate-flows':
        financial.externalFlows.push(financial.externalFlows[1]);
        break;

      case 'incomplete-flows':
        financial.externalFlows.pop();
        break;

      case 'zero-opening':
        if (financial.baselineNav.status === 'available') {
          financial.baselineNav.nav = '0';
        }
        break;

      case 'zero-closing':
        financial.performance.days[3].nav = {
          date: dates[3],
          status: 'available',
          nav: '0'
        };
        break;

      case 'terminal-flow-cancellation':
        financial.externalFlows[3].externalNetFlows = '1225.1';
        break;

      case 'negative-opening':
        if (financial.baselineNav.status === 'available') {
          financial.baselineNav.nav = '-1000';
        }
        break;

      case 'multiple-root-candidate':
        financial.externalFlows[0].externalNetFlows = '-2300';
        financial.externalFlows[1].externalNetFlows = '1320';
        break;

      case 'reverse-dates':
        dates.reverse();
        break;
    }

    const reference = calculateMwrPeriods(
      financial,
      dates.map((date) => ({
        startDate: financial.performance.startDate,
        endDate: date
      }))
    );

    const expected = reference.map(({ endDate, result }) => ({
      date: endDate,
      periodReturn: result.status === 'CALCULATED' ? result.periodReturn : null,
      annualizedReturn:
        result.status === 'CALCULATED' ? result.annualizedReturn : null
    }));

    expect(calculatePortfolioMwrChart(financial, dates)).toEqual({
      status: 'HANDLED',
      points: expected
    });
  });

  const dates = ['2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'];

  it('builds cumulative effective returns', () => {
    const result = calculatePortfolioMwrChart(fixture(), dates);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points).toHaveLength(4);

      expect(result.points[0].periodReturn).toBeCloseTo(0.01, 10);

      expect(result.points[1].periodReturn).toBeCloseTo(0.01, 10);

      expect(result.points[2].periodReturn).toBeGreaterThan(0.01);
    }
  });

  it('keeps annualized and effective returns distinct', () => {
    const result = calculatePortfolioMwrChart(fixture(), dates);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points[0].periodReturn).toBeCloseTo(0.01, 10);

      expect(result.points[0].annualizedReturn).toBeCloseTo(
        Math.pow(1.01, 365) - 1,
        7
      );
    }
  });

  it('preserves the requested chart dates', () => {
    const selected = [dates[0], dates[3]];

    const result = calculatePortfolioMwrChart(fixture(), selected);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points.map(({ date }) => date)).toEqual(selected);
    }
  });

  it('preserves missing cumulative flow coverage', () => {
    const financial = fixture();

    financial.externalFlows[1].externalNetFlows = null;

    const result = calculatePortfolioMwrChart(financial, dates);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points[0].periodReturn).toBeCloseTo(0.01, 10);

      for (const point of result.points.slice(1)) {
        expect(point.periodReturn).toBeNull();
        expect(point.annualizedReturn).toBeNull();
      }
    }
  });

  it('preserves genuine zero returns', () => {
    const financial = fixture();

    financial.performance.days[0].nav = {
      date: dates[0],
      status: 'available',
      nav: '1000'
    };

    const result = calculatePortfolioMwrChart(financial, [dates[0]]);

    expect(result).toEqual({
      status: 'HANDLED',
      points: [
        {
          date: dates[0],
          periodReturn: 0,
          annualizedReturn: 0
        }
      ]
    });
  });

  it('preserves missing closing valuations', () => {
    const financial = fixture();

    financial.performance.days[0].nav = {
      date: dates[0],
      status: 'unavailable',
      nav: null,
      reason: 'missing_securities_valuation'
    };

    const result = calculatePortfolioMwrChart(financial, dates);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.points[0].periodReturn).toBeNull();

      expect(result.points[1].periodReturn).toBeCloseTo(0.01, 10);
    }
  });

  it('preserves explicit legacy compatibility', () => {
    const financial = fixture();

    financial.mwrPerimeter = { status: 'LEGACY' };

    expect(calculatePortfolioMwrChart(financial, dates)).toEqual({
      status: 'LEGACY'
    });
  });

  it('does not silently fall back for mixed portfolios', () => {
    const financial = fixture();

    financial.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'MIXED_CASH'
    };

    expect(calculatePortfolioMwrChart(financial, dates)).toEqual({
      status: 'HANDLED',
      points: dates.map((date) => ({
        date,
        periodReturn: null,
        annualizedReturn: null
      }))
    });
  });

  it('rejects chart dates outside the acquisition', () => {
    const result = calculatePortfolioMwrChart(fixture(), ['2026-01-06']);

    expect(result).toEqual({
      status: 'HANDLED',
      points: [
        {
          date: '2026-01-06',
          periodReturn: null,
          annualizedReturn: null
        }
      ]
    });
  });

  it('preserves an empty chart request', () => {
    expect(calculatePortfolioMwrChart(fixture(), [])).toEqual({
      status: 'HANDLED',
      points: []
    });
  });

  it('does not mutate the financial acquisition', () => {
    const financial = fixture();
    const before = JSON.stringify(financial);

    calculatePortfolioMwrChart(financial, dates);

    expect(JSON.stringify(financial)).toBe(before);
  });
});
