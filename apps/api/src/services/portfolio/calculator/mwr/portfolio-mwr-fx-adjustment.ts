import { Big } from 'big.js';

import {
  MwrCurrencyAmount,
  MwrReferenceRates,
  valueAtConstantFx
} from './portfolio-mwr-constant-fx';

export type MwrFxAdjustmentResult =
  | {
      status: 'AVAILABLE';
      adjustment: string;
      marketResidual: string;
    }
  | {
      status: 'UNAVAILABLE';
      reason:
        | 'INVALID_CONVERSION'
        | 'MISSING_REFERENCE_VALUATION'
        | 'MISSING_MARKET_VALUATION';
    };

/**
 * Computes the valuation difference of a certified
 * internal currency conversion.
 *
 * Legs contain principal only. Explicit fees must
 * remain in the financial valuation.
 *
 * This is a valuation adjustment, not an external
 * capital flow.
 */
export function calculateMwrFxAdjustment({
  legs,
  baseCurrency,
  referenceRates,
  marketRates
}: {
  legs: readonly MwrCurrencyAmount[];
  baseCurrency: string;
  referenceRates: MwrReferenceRates;
  marketRates: MwrReferenceRates;
}): MwrFxAdjustmentResult {
  const invalid = {
    status: 'UNAVAILABLE',
    reason: 'INVALID_CONVERSION'
  } as const;

  if (legs.length !== 2) {
    return invalid;
  }

  const [first, second] = legs;

  try {
    const left = new Big(first.amount);
    const right = new Big(second.amount);

    if (left.eq(0) || right.eq(0) || left.gt(0) === right.gt(0)) {
      return invalid;
    }

    if (first.currency === second.currency) {
      return left.plus(right).eq(0)
        ? {
            status: 'AVAILABLE',
            adjustment: '0',
            marketResidual: '0'
          }
        : invalid;
    }
  } catch {
    return invalid;
  }

  const reference = valueAtConstantFx({
    amounts: legs,
    baseCurrency,
    referenceRates
  });

  if (reference.status !== 'AVAILABLE') {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_REFERENCE_VALUATION'
    };
  }

  const market = valueAtConstantFx({
    amounts: legs,
    baseCurrency,
    referenceRates: marketRates
  });

  if (market.status !== 'AVAILABLE') {
    return {
      status: 'UNAVAILABLE',
      reason: 'MISSING_MARKET_VALUATION'
    };
  }

  return {
    status: 'AVAILABLE',
    adjustment: new Big(reference.value).minus(market.value).toFixed(),
    marketResidual: market.value
  };
}
