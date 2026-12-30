import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import {
  calculateMwrFromDailyNav,
  PortfolioMwrNavResult
} from './portfolio-mwr-nav-adapter';

export interface PortfolioMwrPeriod {
  startDate: string;
  endDate: string;
}

export interface PortfolioMwrPeriodResult extends PortfolioMwrPeriod {
  result: PortfolioMwrNavResult;
}

function previousDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);

  value.setUTCDate(value.getUTCDate() - 1);

  return value.toISOString().slice(0, 10);
}

function isCivilDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }

  const timestamp = Date.parse(`${date}T00:00:00.000Z`);

  return (
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === date
  );
}

/**
 * Calculates multiple independent MWR periods from one
 * coherent financial acquisition.
 *
 * Each period includes external flows from startDate
 * through endDate, using the previous day's closing NAV
 * as its opening valuation.
 */
function createDateSelector<T extends { date: string }>(
  items: readonly T[]
): (startDate: string, endDate: string) => T[] {
  const sorted = items.every(
    (item, index) => index === 0 || items[index - 1].date <= item.date
  );

  // Preserve validation behavior for malformed acquisitions.
  if (!sorted) {
    return (startDate, endDate) =>
      items.filter(({ date }) => date >= startDate && date <= endDate);
  }

  function boundary(date: string, inclusive: boolean): number {
    let low = 0;
    let high = items.length;

    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const current = items[middle].date;

      if (current < date || (inclusive && current === date)) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return low;
  }

  return (startDate, endDate) =>
    items.slice(boundary(startDate, false), boundary(endDate, true));
}

export function calculateMwrPeriods(
  financial: DailyNavFinancialResult,
  periods: readonly PortfolioMwrPeriod[]
): PortfolioMwrPeriodResult[] {
  const { performance } = financial;

  const selectFlows = createDateSelector(financial.externalFlows);

  const selectDays = createDateSelector(performance.days);

  const navByDate = new Map(
    performance.days.map(({ date, nav }) => [date, nav])
  );

  navByDate.set(financial.baselineNav.date, financial.baselineNav);

  return periods.map(({ startDate, endDate }) => {
    const wrap = (result: PortfolioMwrNavResult): PortfolioMwrPeriodResult => ({
      startDate,
      endDate,
      result
    });

    if (
      !isCivilDate(startDate) ||
      !isCivilDate(endDate) ||
      startDate > endDate ||
      startDate < performance.startDate ||
      endDate > performance.endDate
    ) {
      return wrap({
        status: 'UNAVAILABLE',
        reason: 'INVALID_INTERVAL'
      });
    }

    const baselineDate = previousDay(startDate);
    // A certified start-of-day zero may open this interval, but cannot close
    // an earlier interval or replace its unavailable historical NAV.
    const baselineNav =
      financial.openingBoundaryNav?.date === baselineDate
        ? financial.openingBoundaryNav
        : navByDate.get(baselineDate);

    const closingNav = navByDate.get(endDate);

    if (!baselineNav || !closingNav) {
      return wrap({
        status: 'UNAVAILABLE',
        reason: 'MISSING_VALUATION'
      });
    }

    return wrap(
      calculateMwrFromDailyNav({
        ...financial,
        baselineNav,
        externalFlows: selectFlows(startDate, endDate),
        performance: {
          ...performance,
          startDate,
          endDate,
          days: selectDays(startDate, endDate)
        }
      })
    );
  });
}
