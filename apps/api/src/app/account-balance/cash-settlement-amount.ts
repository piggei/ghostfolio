import { Big } from 'big.js';
import { isISO4217CurrencyCode } from 'class-validator';

export function matchesSettledAmount(
  expected: string,
  actual: string,
  currency: string
): boolean {
  if (!isISO4217CurrencyCode(currency)) {
    return new Big(expected).eq(actual);
  }

  const fractionDigits = new Intl.NumberFormat('en', {
    currency,
    style: 'currency'
  }).resolvedOptions().maximumFractionDigits;

  return new Big(expected)
    .round(fractionDigits, Big.roundHalfUp)
    .eq(new Big(actual).round(fractionDigits, Big.roundHalfUp));
}
