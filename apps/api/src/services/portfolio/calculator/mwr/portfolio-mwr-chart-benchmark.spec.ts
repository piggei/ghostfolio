import { performance as clock } from 'node:perf_hooks';

import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrChart } from './portfolio-mwr-chart';

const DAILY_RETURN = 0.0001;
const INITIAL_NAV = 10000;
const MAX_POINTS = 365;

function civilDate(day: number): string {
  return new Date(Date.UTC(2000, 0, 1 + day)).toISOString().slice(0, 10);
}

function fixture(days: number): DailyNavFinancialResult {
  return {
    mwrPerimeter: { status: 'CERTIFIED' },
    baselineNav: {
      date: civilDate(0),
      status: 'available',
      nav: String(INITIAL_NAV)
    },
    accounts: [
      {
        accountId: 'benchmark-account',
        source: 'managed',
        included: true
      }
    ],
    externalFlows: Array.from({ length: days }, (_, index) => ({
      date: civilDate(index + 1),
      externalNetFlows: '0'
    })),
    performance: {
      userId: 'benchmark-user',
      baseCurrency: 'EUR',
      startDate: civilDate(1),
      endDate: civilDate(days),
      maxAgeDays: 7,
      days: Array.from({ length: days }, (_, index) => {
        const day = index + 1;

        const nav = INITIAL_NAV * Math.pow(1 + DAILY_RETURN, day);

        const previous = INITIAL_NAV * Math.pow(1 + DAILY_RETURN, day - 1);

        const date = civilDate(day);

        return {
          date,
          nav: {
            date,
            status: 'available' as const,
            nav: nav.toFixed(8)
          },
          pnl: {
            status: 'available' as const,
            dailyPnl: (nav - previous).toFixed(8)
          }
        };
      })
    }
  };
}

describe('Portfolio MWR historical chart benchmark', () => {
  it.each([365, 1826, 3652, 7305])(
    'calculates a history of %i accounting days',
    (days) => {
      const financial = fixture(days);

      const selectedDays = Array.from(
        { length: Math.min(days, MAX_POINTS) },
        (_, index) =>
          Math.ceil(((index + 1) * days) / Math.min(days, MAX_POINTS))
      );

      const dates = selectedDays.map(civilDate);

      const start = clock.now();

      const result = calculatePortfolioMwrChart(financial, dates);

      const elapsed = clock.now() - start;

      expect(result.status).toBe('HANDLED');

      if (result.status === 'HANDLED') {
        expect(result.points).toHaveLength(dates.length);

        result.points.forEach((point, index) => {
          const expected = Math.expm1(
            Math.log1p(DAILY_RETURN) * selectedDays[index]
          );

          expect(point.periodReturn).not.toBeNull();

          expect(point.periodReturn).toBeCloseTo(expected, 7);
        });

        console.info(
          `MWR benchmark: ${days} days, ` +
            `${dates.length} points, ` +
            `${elapsed.toFixed(2)} ms`
        );
      }
    },
    60000
  );
});
