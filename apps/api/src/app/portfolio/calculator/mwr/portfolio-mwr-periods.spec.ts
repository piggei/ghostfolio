import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculateMwrFromDailyNav } from './portfolio-mwr-nav-adapter';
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

describe('Portfolio MWR reusable financial periods', () => {
  it('calculates independent daily returns', () => {
    const financial = fixture();

    const results = calculateMwrPeriods(
      financial,
      financial.performance.days.map(({ date }) => ({
        startDate: date,
        endDate: date
      }))
    );

    expect(results).toHaveLength(4);

    const expected = [0.01, 0, 0.01, 0];

    results.forEach(({ result }, index) => {
      expect(result.status).toBe('CALCULATED');

      if (result.status === 'CALCULATED') {
        expect(result.periodReturn).toBeCloseTo(expected[index], 10);
      }
    });
  });

  it('preserves the full interval result', () => {
    const financial = fixture();

    const [period] = calculateMwrPeriods(financial, [
      {
        startDate: '2026-01-02',
        endDate: '2026-01-05'
      }
    ]);

    expect(period.result).toEqual(calculateMwrFromDailyNav(financial));
  });

  it('calculates overlapping cumulative periods', () => {
    const results = calculateMwrPeriods(fixture(), [
      {
        startDate: '2026-01-02',
        endDate: '2026-01-03'
      },
      {
        startDate: '2026-01-02',
        endDate: '2026-01-05'
      }
    ]);

    expect(results[0].result.status).toBe('CALCULATED');
    expect(results[1].result.status).toBe('CALCULATED');

    if (results[0].result.status === 'CALCULATED') {
      expect(results[0].result.periodReturn).toBeCloseTo(0.01, 10);
    }

    if (
      results[0].result.status === 'CALCULATED' &&
      results[1].result.status === 'CALCULATED'
    ) {
      expect(results[1].result.periodReturn).toBeGreaterThan(
        results[0].result.periodReturn
      );
    }
  });

  it('does not contaminate independent periods with missing flows', () => {
    const financial = fixture();

    financial.externalFlows[1].externalNetFlows = null;

    const results = calculateMwrPeriods(financial, [
      {
        startDate: '2026-01-02',
        endDate: '2026-01-03'
      },
      {
        startDate: '2026-01-04',
        endDate: '2026-01-04'
      }
    ]);

    expect(results[0].result).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });

    expect(results[1].result.status).toBe('CALCULATED');
  });

  it('rejects a period with unavailable opening NAV', () => {
    const financial = fixture();

    financial.performance.days[0].nav = {
      date: '2026-01-02',
      status: 'unavailable',
      nav: null,
      reason: 'missing_securities_valuation'
    };

    const [period] = calculateMwrPeriods(financial, [
      {
        startDate: '2026-01-03',
        endDate: '2026-01-04'
      }
    ]);

    expect(period.result).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_VALUATION'
    });
  });

  it.each([
    ['2026-01-01', '2026-01-03'],
    ['2026-01-02', '2026-01-06'],
    ['2026-01-04', '2026-01-02'],
    ['2026-02-30', '2026-03-01'],
    ['invalid-date', '2026-01-03']
  ])('rejects invalid interval %s to %s', (startDate, endDate) => {
    const [period] = calculateMwrPeriods(fixture(), [{ startDate, endDate }]);

    expect(period.result).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_INTERVAL'
    });
  });

  it('preserves the original financial acquisition', () => {
    const financial = fixture();
    const before = JSON.stringify(financial);

    calculateMwrPeriods(financial, [
      {
        startDate: '2026-01-03',
        endDate: '2026-01-04'
      }
    ]);

    expect(JSON.stringify(financial)).toBe(before);
  });

  it('preserves perimeter certification restrictions', () => {
    const financial = fixture();

    financial.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_SETTLED_ACTIVITY'
    };

    const [period] = calculateMwrPeriods(financial, [
      {
        startDate: '2026-01-02',
        endDate: '2026-01-04'
      }
    ]);

    expect(period.result).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'UNCERTIFIED_PERIMETER'
    });
  });

  it('returns an empty result for an empty period request', () => {
    expect(calculateMwrPeriods(fixture(), [])).toEqual([]);
  });
});
