import { Big } from 'big.js';

import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import {
  calculatePreparedXirr,
  XirrFlow,
  XirrNormalizationCache
} from '../xirr';
import {
  resolvePortfolioMwrResult,
  resolveTotalCapitalLoss
} from './portfolio-mwr';
import { calculateMwrPeriods } from './portfolio-mwr-periods';

export interface PortfolioMwrChartPoint {
  date: string;
  periodReturn: number | null;
  annualizedReturn: number | null;
}

export type PortfolioMwrChartResult =
  | { status: 'LEGACY' }
  | {
      status: 'HANDLED';
      points: PortfolioMwrChartPoint[];
    };

/**
 * Builds cumulative MWR observations from one coherent
 * financial acquisition.
 *
 * Returns are decimal ratios, not percentage points.
 * Missing returns must remain distinct from zero.
 */
/**
 * Validates and prepares a canonical financial acquisition once.
 * Undefined requests the original validation path.
 */
function prepareCumulativeChart(
  financial: DailyNavFinancialResult,
  dates: readonly string[]
): PortfolioMwrChartPoint[] | undefined {
  const { performance, baselineNav, externalFlows, accounts } = financial;

  if (
    accounts.length === 0 ||
    accounts.some(
      ({ source, included }) => source !== 'managed' || !included
    ) ||
    baselineNav.status !== 'available'
  ) {
    return undefined;
  }

  function dayNumber(date: string): number {
    const timestamp = Date.parse(date + 'T00:00:00.000Z');

    if (
      !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0, 10) !== date
    ) {
      return NaN;
    }

    return timestamp / 86400000;
  }

  const start = dayNumber(performance.startDate);
  const end = dayNumber(performance.endDate);
  const baseline = dayNumber(baselineNav.date);

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    baseline !== start - 1 ||
    end < start ||
    externalFlows.length !== end - start + 1
  ) {
    return undefined;
  }

  const flows: XirrFlow[] = [];

  const openingValue = new Big(baselineNav.nav);

  if (!openingValue.eq(0)) {
    flows.push({
      day: baseline,
      value: openingValue.neg()
    });
  }
  let firstMissingFlow: string | undefined;

  for (const [index, flow] of externalFlows.entries()) {
    if (dayNumber(flow.date) !== start + index) {
      return undefined;
    }

    if (flow.externalNetFlows === null) {
      firstMissingFlow ??= flow.date;
      continue;
    }

    try {
      const amount = new Big(flow.externalNetFlows);

      if (!amount.eq(0)) {
        flows.push({
          day: start + index,
          value: amount.neg()
        });
      }
    } catch {
      return undefined;
    }
  }

  const navByDate = new Map(
    performance.days.map(({ date, nav }) => [date, nav])
  );

  if (navByDate.size !== performance.days.length) {
    return undefined;
  }

  function flowBoundary(day: number): number {
    let low = 0;
    let high = flows.length;

    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);

      if (flows[middle].day <= day) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return low;
  }

  const normalizationCache = new XirrNormalizationCache();

  return dates.map((date) => {
    const unavailable = {
      date,
      periodReturn: null,
      annualizedReturn: null
    };

    const day = dayNumber(date);
    const closingNav = navByDate.get(date);

    if (
      !Number.isFinite(day) ||
      day < start ||
      day > end ||
      closingNav?.status !== 'available' ||
      closingNav.date !== date ||
      (firstMissingFlow !== undefined && date >= firstMissingFlow)
    ) {
      return unavailable;
    }

    const periodFlows = flows.slice(0, flowBoundary(day));
    const closingValue = new Big(closingNav.nav);

    const result =
      resolveTotalCapitalLoss({
        flows: periodFlows,
        closingValue,
        endDay: day
      }) ??
      resolvePortfolioMwrResult(
        calculatePreparedXirr(
          periodFlows,
          {
            day,
            value: closingValue
          },
          normalizationCache,
          { allowHighPositiveTwoFlowRate: true }
        ),
        day - baseline
      );

    if (result.status !== 'CALCULATED') {
      return unavailable;
    }

    return {
      date,
      periodReturn: result.periodReturn,
      annualizedReturn: result.annualizedReturn
    };
  });
}

export function calculatePortfolioMwrChart(
  financial: DailyNavFinancialResult,
  dates: readonly string[]
): PortfolioMwrChartResult {
  if (financial.mwrPerimeter.status === 'LEGACY') {
    return { status: 'LEGACY' };
  }

  if (financial.mwrPerimeter.status !== 'CERTIFIED') {
    return {
      status: 'HANDLED',
      points: dates.map((date) => ({
        date,
        periodReturn: null,
        annualizedReturn: null
      }))
    };
  }

  const prepared = prepareCumulativeChart(financial, dates);

  if (prepared !== undefined) {
    return {
      status: 'HANDLED',
      points: prepared
    };
  }

  const results = calculateMwrPeriods(
    financial,
    dates.map((date) => ({
      startDate: financial.performance.startDate,
      endDate: date
    }))
  );

  return {
    status: 'HANDLED',
    points: results.map(({ endDate, result }) => ({
      date: endDate,
      periodReturn: result.status === 'CALCULATED' ? result.periodReturn : null,
      annualizedReturn:
        result.status === 'CALCULATED' ? result.annualizedReturn : null
    }))
  };
}
