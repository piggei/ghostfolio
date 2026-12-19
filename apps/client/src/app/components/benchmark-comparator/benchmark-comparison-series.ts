import {
  LineChartItem,
  NullableLineChartItem
} from '@ghostfolio/common/interfaces';

// Portfolio returns are ratios; benchmark values are already percentages.
// A missing value must remain a gap, not zero or an interpolated return.
export function getBenchmarkComparisonSeries(
  portfolio: NullableLineChartItem[],
  benchmark: LineChartItem[]
) {
  const byDate = new Map(benchmark.map(({ date, value }) => [date, value]));
  return {
    dates: portfolio.map(({ date }) => date),
    portfolio: portfolio.map(({ value }) =>
      value == null ? null : value * 100
    ),
    benchmark: portfolio.map(({ date }) => byDate.get(date) ?? null)
  };
}
