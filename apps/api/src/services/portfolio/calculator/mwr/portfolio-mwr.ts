import { Big } from 'big.js';

import { calculateXirr, XirrResult } from '../xirr';

export interface PortfolioMwrInput {
  baselineDate: string;
  endDate: string;
  openingValue: Big | null;
  closingValue: Big | null;

  /**
   * Reporting-currency external capital flows.
   * Positive amounts enter the portfolio.
   * Negative amounts leave the portfolio.
   * Null indicates unavailable classification or valuation.
   *
   * The caller must certify complete interval coverage.
   */
  externalFlows:
    | readonly {
        date: string;
        amount: Big;
      }[]
    | null;
}

export type PortfolioMwrResult =
  | {
      status: 'CALCULATED';
      annualizedReturn: number;
      periodReturn: number;
    }
  | {
      status: 'UNAVAILABLE';
      reason:
        | 'INVALID_INTERVAL'
        | 'MISSING_VALUATION'
        | 'MISSING_EXTERNAL_FLOWS'
        | 'INVALID_FLOW_DATE'
        | 'INSUFFICIENT_CASH_FLOWS'
        | 'UNDEFINED_XIRR';
    };

function civilDay(date: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return undefined;
  }

  const timestamp = Date.parse(`${date}T00:00:00.000Z`);

  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== date
  ) {
    return undefined;
  }

  return timestamp / 86400000;
}

/**
 * Calculates the return of a fixed portfolio perimeter.
 *
 * Opening and closing valuations are end-of-day values.
 * External flows belong to (baselineDate, endDate].
 * Internal movements, retained income and expenses are
 * represented by the valuations, not by investor flows.
 */
export function resolveTotalCapitalLoss({
  flows,
  closingValue,
  endDay
}: {
  flows: readonly { day: number; value: Big }[];
  closingValue: Big;
  endDay: number;
}): PortfolioMwrResult | undefined {
  if (!closingValue.eq(0)) {
    return undefined;
  }

  // Investor-perspective cash flows:
  // negative values represent invested capital.
  if (
    flows.some(({ value }) => value.gt(0)) ||
    !flows.some(({ day, value }) => day < endDay && value.lt(0))
  ) {
    return undefined;
  }

  // Financial boundary, not a finite XIRR root.
  return {
    status: 'CALCULATED',
    annualizedReturn: -1,
    periodReturn: -1
  };
}

export function calculatePortfolioMwr({
  baselineDate,
  endDate,
  openingValue,
  closingValue,
  externalFlows
}: PortfolioMwrInput): PortfolioMwrResult {
  const start = civilDay(baselineDate);
  const end = civilDay(endDate);

  if (start === undefined || end === undefined || end <= start) {
    return {
      status: 'UNAVAILABLE',
      reason: 'INVALID_INTERVAL'
    };
  }

  if (openingValue === null || closingValue === null) {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_VALUATION'
    };
  }

  if (externalFlows === null) {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    };
  }

  for (const { date } of externalFlows) {
    const day = civilDay(date);

    if (day === undefined || day <= start || day > end) {
      return {
        status: 'UNAVAILABLE',
        reason: 'INVALID_FLOW_DATE'
      };
    }
  }

  const totalLoss = resolveTotalCapitalLoss({
    flows: [
      {
        day: start,
        value: openingValue.neg()
      },
      ...externalFlows.map(({ date, amount }) => ({
        day: civilDay(date)!,
        value: amount.neg()
      }))
    ],
    closingValue,
    endDay: end
  });

  if (totalLoss !== undefined) {
    return totalLoss;
  }

  const result = calculateXirr(
    [
      {
        date: baselineDate,
        value: openingValue.neg()
      },
      ...externalFlows.map(({ date, amount }) => ({
        date,
        value: amount.neg()
      })),
      {
        date: endDate,
        value: closingValue
      }
    ],
    undefined,
    { allowHighPositiveTwoFlowRate: true }
  );

  return resolvePortfolioMwrResult(result, end - start);
}

/**
 * Converts an XIRR result to the common portfolio MWR contract.
 */
export function resolvePortfolioMwrResult(
  result: XirrResult,
  days: number
): PortfolioMwrResult {
  if (!Number.isFinite(days) || days <= 0) {
    return {
      status: 'UNAVAILABLE',
      reason: 'INVALID_INTERVAL'
    };
  }

  if (result.status === 'INSUFFICIENT_CASH_FLOWS') {
    return {
      status: 'UNAVAILABLE',
      reason: 'INSUFFICIENT_CASH_FLOWS'
    };
  }

  if (
    result.status !== 'CALCULATED' ||
    !Number.isFinite(result.rate) ||
    result.rate <= -1
  ) {
    return {
      status: 'UNAVAILABLE',
      reason: 'UNDEFINED_XIRR'
    };
  }

  const periodReturn = Math.expm1((Math.log1p(result.rate) * days) / 365);

  if (!Number.isFinite(periodReturn)) {
    return {
      status: 'UNAVAILABLE',
      reason: 'UNDEFINED_XIRR'
    };
  }

  return {
    status: 'CALCULATED',
    annualizedReturn: result.rate,
    periodReturn
  };
}
