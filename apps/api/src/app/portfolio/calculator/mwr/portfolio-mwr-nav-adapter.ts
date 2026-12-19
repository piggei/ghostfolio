import { Big } from 'big.js';

import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwr, PortfolioMwrResult } from './portfolio-mwr';

export type PortfolioMwrNavResult =
  | PortfolioMwrResult
  | {
      status: 'UNSUPPORTED_PERIMETER';
      reason:
        | 'LEGACY_CASH'
        | 'EXCLUDED_CASH'
        | 'UNVERIFIED_ACCOUNTS'
        | 'UNCERTIFIED_PERIMETER';
    };

function nextDay(date: string): string {
  const day = new Date(`${date}T00:00:00.000Z`);

  day.setUTCDate(day.getUTCDate() + 1);

  return day.toISOString().slice(0, 10);
}

/**
 * Adapts one coherent Daily NAV acquisition to the
 * portfolio-level MWR engine.
 *
 * The caller must additionally certify that the account
 * and securities perimeter matches the requested view.
 */
export function calculateMwrFromDailyNav(
  result: DailyNavFinancialResult
): PortfolioMwrNavResult {
  const { performance, baselineNav, externalFlows, accounts } = result;

  if (accounts.length === 0) {
    return {
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'UNVERIFIED_ACCOUNTS'
    };
  }

  if (accounts.some(({ source }) => source === 'legacy')) {
    return {
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'LEGACY_CASH'
    };
  }

  if (accounts.some(({ included }) => !included)) {
    return {
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'EXCLUDED_CASH'
    };
  }

  if (result.mwrPerimeter.status !== 'CERTIFIED') {
    return {
      status: 'UNSUPPORTED_PERIMETER',
      reason:
        result.mwrPerimeter.status === 'LEGACY'
          ? 'LEGACY_CASH'
          : 'UNCERTIFIED_PERIMETER'
    };
  }

  const closingNav = performance.days.at(-1)?.nav;

  if (
    baselineNav.status !== 'available' ||
    closingNav?.status !== 'available'
  ) {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_VALUATION'
    };
  }

  if (
    nextDay(baselineNav.date) !== performance.startDate ||
    closingNav.date !== performance.endDate
  ) {
    return {
      status: 'UNAVAILABLE',
      reason: 'INVALID_INTERVAL'
    };
  }

  const flows: { date: string; amount: Big }[] = [];

  let expectedDate = performance.startDate;

  try {
    for (const flow of externalFlows) {
      if (
        flow.date !== expectedDate ||
        flow.date > performance.endDate ||
        flow.externalNetFlows === null
      ) {
        return {
          status: 'UNAVAILABLE',
          reason: 'MISSING_EXTERNAL_FLOWS'
        };
      }

      const amount = new Big(flow.externalNetFlows);

      if (!amount.eq(0)) {
        flows.push({
          date: flow.date,
          amount
        });
      }

      expectedDate = nextDay(expectedDate);
    }
  } catch {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    };
  }

  if (expectedDate !== nextDay(performance.endDate)) {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    };
  }

  return calculatePortfolioMwr({
    baselineDate: baselineNav.date,
    endDate: closingNav.date,
    openingValue: new Big(baselineNav.nav),
    closingValue: new Big(closingNav.nav),
    externalFlows: flows
  });
}
