import { Big } from 'big.js';
import { performance as clock } from 'node:perf_hooks';

import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrChart } from './portfolio-mwr-chart';

const DAILY_RETURN = 0.0001;
const INITIAL_NAV = 10000;
const MAX_POINTS = 365;

function civilDate(day: number): string {
  return new Date(Date.UTC(2000, 0, 1 + day)).toISOString().slice(0, 10);
}

function fixture(days: number, frequency: number): DailyNavFinancialResult {
  let nav = new Big(INITIAL_NAV);
  let flowCount = 0;

  const externalFlows: DailyNavFinancialResult['externalFlows'] = [];

  const observations: DailyNavFinancialResult['performance']['days'] = [];

  for (let day = 1; day <= days; day++) {
    const date = civilDate(day);
    const gain = nav.times(DAILY_RETURN);

    let flow = new Big(0);

    if (day % frequency === 0) {
      flowCount++;

      flow = new Big(flowCount % 4 === 0 ? -50 : 100);
    }

    nav = nav.plus(gain).plus(flow).round(12);

    externalFlows.push({
      date,
      externalNetFlows: flow.toFixed()
    });

    observations.push({
      date,
      nav: {
        date,
        status: 'available',
        nav: nav.toFixed()
      },
      pnl: {
        status: 'available',
        dailyPnl: gain.toFixed()
      }
    });
  }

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
    externalFlows,
    performance: {
      userId: 'benchmark-user',
      baseCurrency: 'EUR',
      startDate: civilDate(1),
      endDate: civilDate(days),
      maxAgeDays: 7,
      days: observations
    }
  };
}

describe('Portfolio MWR cash-flow benchmark', () => {
  it.each([
    { days: 365, frequency: 30 },
    { days: 1826, frequency: 30 },
    { days: 3652, frequency: 30 },
    { days: 7305, frequency: 30 },
    { days: 3652, frequency: 7 },
    { days: 7305, frequency: 7 },
    { days: 365, frequency: 1 },
    { days: 3652, frequency: 1 },
    { days: 7305, frequency: 1 }
  ])(
    'calculates $days days with flows every $frequency days',
    ({ days, frequency }) => {
      const financial = fixture(days, frequency);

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

        let maximumError = 0;

        result.points.forEach((point, index) => {
          const expected = Math.expm1(
            Math.log1p(DAILY_RETURN) * selectedDays[index]
          );

          expect(point.periodReturn).not.toBeNull();

          const error = Math.abs(Number(point.periodReturn) - expected);

          maximumError = Math.max(maximumError, error);

          expect(point.periodReturn).toBeCloseTo(expected, 7);
        });

        console.info(
          `MWR cash-flow benchmark: ${days} days, ` +
            `${Math.floor(days / frequency)} flows, ` +
            `${dates.length} points, ` +
            `${elapsed.toFixed(2)} ms, ` +
            `maximum error ${maximumError.toExponential(3)}`
        );
      }
    },
    120000
  );
});
