import { createHash } from 'node:crypto';

export interface PortfolioResponseFxCapture {
  readonly version: 1;
  readonly id: string;
  readonly dependencyKey: string;
  readonly userId: string;
  readonly userCurrency: string;
  readonly derivedCurrencyFactors: Readonly<Record<string, number>>;
  readonly exchangeRates: Readonly<Record<string, number>>;
}

export class PortfolioResponseFxRateUnavailableError extends Error {}

type CaptureInput = Omit<PortfolioResponseFxCapture, 'id' | 'version'>;

function canonicalRates(rates: Readonly<Record<string, number>>) {
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) {
    throw new Error('Invalid portfolio response FX map');
  }
  const entries = Object.entries(rates).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  if (
    entries.some(([pair, rate]) => !pair || !Number.isFinite(rate) || rate <= 0)
  ) {
    throw new Error('Invalid portfolio response FX rate');
  }
  return entries;
}

/** A stable identity over the exact rate values, not just their DB revision. */
export function createPortfolioResponseFxCapture(
  input: CaptureInput
): PortfolioResponseFxCapture {
  const { dependencyKey, userId, userCurrency } = input;
  if (
    typeof dependencyKey !== 'string' ||
    !dependencyKey ||
    typeof userId !== 'string' ||
    !userId ||
    typeof userCurrency !== 'string' ||
    !userCurrency
  ) {
    throw new Error('Invalid portfolio response FX scope');
  }
  const derived = canonicalRates(input.derivedCurrencyFactors);
  const rates = canonicalRates(input.exchangeRates);
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        'portfolio-response-fx-v1',
        dependencyKey,
        userId,
        userCurrency,
        derived,
        rates
      ])
    )
    .digest('hex');
  return Object.freeze({
    version: 1,
    id,
    dependencyKey,
    userId,
    userCurrency,
    derivedCurrencyFactors: Object.freeze(Object.fromEntries(derived)),
    exchangeRates: Object.freeze(Object.fromEntries(rates))
  });
}

/** Rebuild after queue serialization; do not trust a supplied digest or mutable map. */
export function validatePortfolioResponseFxCapture(
  capture: PortfolioResponseFxCapture
): PortfolioResponseFxCapture {
  if (capture?.version !== 1) {
    throw new Error('Unsupported portfolio response FX capture');
  }
  const normalized = createPortfolioResponseFxCapture(capture);
  if (normalized.id !== capture.id) {
    throw new Error('Invalid portfolio response FX capture identity');
  }
  return normalized;
}
