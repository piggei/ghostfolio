import { getBenchmarkComparisonSeries } from './benchmark-comparison-series';

describe('Benchmark comparison gaps', () => {
  it('keeps dates, zero returns and missing returns distinct', () => {
    expect(
      getBenchmarkComparisonSeries(
        [
          { date: '2026-01-01', value: 0 },
          { date: '2026-01-02', value: null },
          { date: '2026-01-03', value: 0.12 }
        ],
        [
          { date: '2026-01-01', value: 0 },
          { date: '2026-01-02', value: 3 }
        ]
      )
    ).toEqual({
      dates: ['2026-01-01', '2026-01-02', '2026-01-03'],
      portfolio: [0, null, 12],
      benchmark: [0, 3, null]
    });
  });
});
