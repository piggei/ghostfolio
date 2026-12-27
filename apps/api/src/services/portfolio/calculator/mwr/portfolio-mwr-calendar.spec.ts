import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrCalendar } from './portfolio-mwr-calendar';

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

describe('Patrimonial MWR calendar contract', () => {
  const periods = [
    {
      startDate: '2026-01-02',
      endDate: '2026-01-02'
    },
    {
      startDate: '2026-01-03',
      endDate: '2026-01-03'
    },
    {
      startDate: '2026-01-04',
      endDate: '2026-01-04'
    },
    {
      startDate: '2026-01-05',
      endDate: '2026-01-05'
    }
  ];

  it('returns effective percentage returns', () => {
    const result = calculatePortfolioMwrCalendar(fixture(), periods);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.periods).toHaveLength(4);

      const expected = [1, 0, 1, 0];

      result.periods.forEach((period, index) => {
        expect(period.percentage).toBeCloseTo(expected[index], 8);
      });
    }
  });

  it('preserves the requested period ordering', () => {
    const reversed = [...periods].reverse();

    const result = calculatePortfolioMwrCalendar(fixture(), reversed);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(
        result.periods.map(({ startDate, endDate }) => ({
          startDate,
          endDate
        }))
      ).toEqual(reversed);
    }
  });

  it('allows explicit legacy compatibility', () => {
    const financial = fixture();

    financial.mwrPerimeter = { status: 'LEGACY' };

    expect(calculatePortfolioMwrCalendar(financial, periods)).toEqual({
      status: 'LEGACY'
    });
  });

  it('does not silently fall back for mixed accounts', () => {
    const financial = fixture();

    financial.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'MIXED_CASH'
    };

    expect(calculatePortfolioMwrCalendar(financial, periods)).toEqual({
      status: 'HANDLED',
      periods
    });
  });

  it('does not fall back for uncertified activities', () => {
    const financial = fixture();

    financial.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_SETTLED_ACTIVITY'
    };

    expect(calculatePortfolioMwrCalendar(financial, periods)).toEqual({
      status: 'HANDLED',
      periods
    });
  });

  it('distinguishes missing flows from genuine zero returns', () => {
    const financial = fixture();

    financial.externalFlows[1].externalNetFlows = null;

    const result = calculatePortfolioMwrCalendar(financial, periods);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.periods[1]).not.toHaveProperty('percentage');

      expect(result.periods[3].percentage).toBeCloseTo(0, 10);
    }
  });

  it('preserves unavailable valuations', () => {
    const financial = fixture();

    financial.performance.days[0].nav = {
      date: '2026-01-02',
      status: 'unavailable',
      nav: null,
      reason: 'missing_securities_valuation'
    };

    const result = calculatePortfolioMwrCalendar(financial, periods);

    expect(result.status).toBe('HANDLED');

    if (result.status === 'HANDLED') {
      expect(result.periods[0]).not.toHaveProperty('percentage');

      expect(result.periods[1]).not.toHaveProperty('percentage');

      expect(result.periods[2].percentage).toBeCloseTo(1, 8);
    }
  });

  it('preserves an empty calendar request', () => {
    expect(calculatePortfolioMwrCalendar(fixture(), [])).toEqual({
      status: 'HANDLED',
      periods: []
    });
  });
});
