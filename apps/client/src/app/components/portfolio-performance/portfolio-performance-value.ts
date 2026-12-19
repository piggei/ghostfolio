import { PortfolioPerformance } from '@ghostfolio/common/interfaces';

/** Select a server-provided value without inferring unavailable cash or net worth. */
export function resolvePerformanceValue(
  performance: PortfolioPerformance | null,
  { showDetails, includeCash }: { showDetails: boolean; includeCash?: boolean }
): number | null {
  if (!performance) return null;
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
  if (!showDetails) {
    const percentage = performance.netPerformancePercentageWithCurrencyEffect;
    return finite(percentage) ? percentage * 100 : null;
  }
  if (
    includeCash !== undefined &&
    (performance.currentNetWorth !== undefined ||
      performance.totalCashInBaseCurrency !== undefined)
  ) {
    if (!finite(performance.currentNetWorth)) return null;
    if (includeCash) return performance.currentNetWorth;
    return finite(performance.totalCashInBaseCurrency)
      ? performance.currentNetWorth - performance.totalCashInBaseCurrency
      : null;
  }
  return finite(performance.currentValueInBaseCurrency)
    ? performance.currentValueInBaseCurrency
    : null;
}
