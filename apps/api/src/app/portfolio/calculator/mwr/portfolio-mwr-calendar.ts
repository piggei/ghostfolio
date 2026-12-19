import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import {
  calculateMwrPeriods,
  PortfolioMwrPeriod
} from './portfolio-mwr-periods';

export interface PortfolioMwrCalendarItem extends PortfolioMwrPeriod {
  percentage?: number;
}

export type PortfolioMwrCalendarResult =
  | { status: 'LEGACY' }
  | {
      status: 'HANDLED';
      periods: PortfolioMwrCalendarItem[];
    };

/**
 * Maps patrimonial MWR to the existing calendar contract.
 *
 * Only explicitly certified legacy portfolios may use
 * the previous calculator. Missing financial data must
 * never trigger a silent methodology change.
 */
export function calculatePortfolioMwrCalendar(
  financial: DailyNavFinancialResult,
  periods: readonly PortfolioMwrPeriod[]
): PortfolioMwrCalendarResult {
  if (financial.mwrPerimeter.status === 'LEGACY') {
    return { status: 'LEGACY' };
  }

  if (financial.mwrPerimeter.status !== 'CERTIFIED') {
    return {
      status: 'HANDLED',
      periods: periods.map(({ startDate, endDate }) => ({
        startDate,
        endDate
      }))
    };
  }

  return {
    status: 'HANDLED',
    periods: calculateMwrPeriods(financial, periods).map(
      ({ startDate, endDate, result }) => {
        if (result.status === 'CALCULATED') {
          const percentage = result.periodReturn * 100;

          if (Number.isFinite(percentage)) {
            return {
              startDate,
              endDate,
              percentage
            };
          }
        }

        return { startDate, endDate };
      }
    )
  };
}
