import { Big } from 'big.js';

export interface MwrCurrencyAmount {
  currency: string;
  amount: string;
}

export type MwrReferenceRates = ReadonlyMap<string, string | null>;

export type MwrConstantFxResult =
  | {
      status: 'AVAILABLE';
      value: string;
    }
  | {
      status: 'UNAVAILABLE';
      reason: 'MISSING_FX' | 'INVALID_AMOUNT' | 'INVALID_FX';
      currency: string;
    };

/**
 * Values monetary components using a common set of
 * reference exchange rates.
 *
 * A rate expresses units of base currency per unit
 * of the original currency.
 */
export function valueAtConstantFx({
  amounts,
  baseCurrency,
  referenceRates
}: {
  amounts: readonly MwrCurrencyAmount[];
  baseCurrency: string;
  referenceRates: MwrReferenceRates;
}): MwrConstantFxResult {
  const totals = new Map<string, Big>();

  for (const { currency, amount } of amounts) {
    try {
      totals.set(
        currency,
        (totals.get(currency) ?? new Big(0)).plus(new Big(amount))
      );
    } catch {
      return {
        status: 'UNAVAILABLE',
        reason: 'INVALID_AMOUNT',
        currency
      };
    }
  }

  let total = new Big(0);

  for (const [currency, amount] of totals) {
    if (amount.eq(0)) {
      continue;
    }

    if (currency === baseCurrency) {
      total = total.plus(amount);
      continue;
    }

    const rate = referenceRates.get(currency);

    if (rate === undefined || rate === null) {
      return {
        status: 'UNAVAILABLE',
        reason: 'MISSING_FX',
        currency
      };
    }

    try {
      const factor = new Big(rate);

      if (factor.lte(0)) {
        return {
          status: 'UNAVAILABLE',
          reason: 'INVALID_FX',
          currency
        };
      }

      total = total.plus(amount.times(factor));
    } catch {
      return {
        status: 'UNAVAILABLE',
        reason: 'INVALID_FX',
        currency
      };
    }
  }

  return {
    status: 'AVAILABLE',
    value: total.toFixed()
  };
}
