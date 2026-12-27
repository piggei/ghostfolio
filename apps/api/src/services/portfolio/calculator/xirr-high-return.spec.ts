import { Big } from 'big.js';

import type { DailyNavFinancialResult } from '../daily-nav-orchestrator.service';
import { calculatePortfolioMwrCalendar } from './mwr/portfolio-mwr-calendar';
import { calculatePortfolioMwrChart } from './mwr/portfolio-mwr-chart';
import { calculatePreparedXirr, calculateXirr } from './xirr';

function fixture(): DailyNavFinancialResult {
  const dates = ['2026-11-30', '2026-12-01', '2026-12-02'];

  return {
    mwrPerimeter: { status: 'CERTIFIED' },
    baselineNav: {
      date: '2026-11-29',
      status: 'available',
      nav: '1250'
    },
    accounts: [
      { accountId: 'managed-eur', source: 'managed', included: true },
      { accountId: 'managed-usd', source: 'managed', included: true }
    ],
    externalFlows: dates.map((date) => ({ date, externalNetFlows: '0' })),
    performance: {
      userId: 'fx-fixture',
      baseCurrency: 'USD',
      startDate: dates[0],
      endDate: dates[2],
      maxAgeDays: 7,
      days: dates.map((date, index) => ({
        date,
        nav: { date, status: 'available' as const, nav: '1600' },
        pnl: {
          status: 'available' as const,
          dailyPnl: index === 0 ? '350' : '0'
        }
      }))
    }
  };
}

const options = { allowHighPositiveTwoFlowRate: true };
const period = { startDate: '2026-11-30', endDate: '2026-12-02' };

describe('XIRR finite high-return numerical boundaries', () => {
  it.each([
    [3, 1250, 1600, 0.28],
    [1, 100, 110, 0.1],
    [2, 100, 150, 0.5]
  ])(
    'solves a finite high return over %i days',
    (days, opening, closing, expected) => {
      const result = calculatePreparedXirr(
        [
          { day: 0, value: new Big(-opening) },
          { day: days, value: new Big(closing) }
        ],
        undefined,
        undefined,
        options
      );

      expect(result.status).toBe('CALCULATED');
      expect(Number.isFinite(result.rate)).toBe(true);
      expect(result.rate).toBeGreaterThan(1_000_000);
      expect(Math.expm1((Math.log1p(result.rate) * days) / 365)).toBeCloseTo(
        expected,
        12
      );
      expect(
        -1 +
          (closing / opening) *
            Math.exp((-Math.log1p(result.rate) * days) / 365)
      ).toBeCloseTo(0, 12);
    }
  );

  it('handles the prepared chart terminal merged with a same-day flow', () => {
    const result = calculatePreparedXirr(
      [
        { day: 0, value: new Big(-1250) },
        { day: 1, value: new Big(0) },
        { day: 3, value: new Big(-200) }
      ],
      { day: 3, value: new Big(1800) },
      undefined,
      options
    );

    expect(result.status).toBe('CALCULATED');
    expect(Math.expm1((Math.log1p(result.rate) * 3) / 365)).toBeCloseTo(
      0.28,
      12
    );
  });

  it('preserves same-day aggregation and monetary scaling', () => {
    const result = calculateXirr(
      [
        { date: '2026-12-02', value: new Big('1600000000000') },
        { date: '2026-11-29', value: new Big('-1000000000000') },
        { date: '2026-11-29', value: new Big('-250000000000') }
      ],
      undefined,
      options
    );

    expect(result.status).toBe('CALCULATED');
    expect(Math.expm1((Math.log1p(result.rate) * 3) / 365)).toBeCloseTo(
      0.28,
      12
    );
  });

  it('does not publish an unrepresentable annual rate', () => {
    const result = calculatePreparedXirr(
      [
        { day: 0, value: new Big(-100) },
        { day: 1, value: new Big(1000) }
      ],
      undefined,
      undefined,
      options
    );

    expect(result.status).toBe('UNDEFINED');
  });

  it('does not invent a root for same-sign flows', () => {
    const result = calculatePreparedXirr(
      [
        { day: 0, value: new Big(-100) },
        { day: 3, value: new Big(-160) }
      ],
      undefined,
      undefined,
      options
    );

    expect(result.status).toBe('UNDEFINED');
  });

  it('returns 28 percentage points for the real FX calendar interval', () => {
    const result = calculatePortfolioMwrCalendar(fixture(), [period]);

    expect(result.status).toBe('HANDLED');
    if (result.status === 'HANDLED') {
      expect(result.periods).toHaveLength(1);
      expect(result.periods[0].percentage).toBeCloseTo(28, 10);
    }
  });

  it('preserves the historical legacy solver for the same extreme interval', () => {
    const result = calculateXirr([
      { date: '2026-11-29', value: new Big(-1250) },
      { date: '2026-12-02', value: new Big(1600) }
    ]);
    expect(result).toEqual({ status: 'UNDEFINED', rate: 0 });
  });

  it('uses the same correction in the optimized cumulative chart', () => {
    const result = calculatePortfolioMwrChart(fixture(), ['2026-12-02']);
    expect(result.status).toBe('HANDLED');
    if (result.status === 'HANDLED') {
      expect(result.points[0].periodReturn).toBeCloseTo(0.28, 12);
    }
  });

  it('preserves unavailable FX valuations', () => {
    const financial = fixture();
    financial.baselineNav = {
      date: '2026-11-29',
      status: 'unavailable',
      nav: null,
      reason: 'missing_exchange_rate'
    };

    expect(calculatePortfolioMwrCalendar(financial, [period])).toEqual({
      status: 'HANDLED',
      periods: [period]
    });
  });

  it('preserves unavailable external flow classification', () => {
    const financial = fixture();
    financial.externalFlows[0].externalNetFlows = null;

    expect(calculatePortfolioMwrCalendar(financial, [period])).toEqual({
      status: 'HANDLED',
      periods: [period]
    });
  });
});
