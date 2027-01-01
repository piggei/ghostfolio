import { scopes } from '@ghostfolio/common/scopes';

import { PortfolioController } from './portfolio.controller';

describe('Portfolio cash value visibility', () => {
  it.each([false, true])(
    'protects cash amounts when value access is %s',
    async (canReadValues) => {
      const result = {
        chart: [],
        performance: {
          currentNetWorth: 380,
          currentValueInBaseCurrency: 0,
          totalCashInBaseCurrency: 380,
          netPerformance: 0,
          netPerformanceWithCurrencyEffect: 0,
          totalInvestment: 0
        }
      };
      const controller = new PortfolioController(
        null,
        { buildFiltersFromQueryParams: () => [] } as never,
        { get: () => false } as never,
        { getPerformance: async () => result } as never,
        { calculateDailyPerformance: jest.fn() } as never,
        { user: { settings: { settings: {} } } } as never
      );
      const response = await controller.getPerformanceV2(
        {
          userId: 'cash-visibility-test',
          scopes: canReadValues
            ? [scopes.portfolioRead, scopes.portfolioReadValues]
            : [scopes.portfolioRead]
        } as never,
        { range: 'max' } as never
      );
      expect(response.performance.totalCashInBaseCurrency).toBe(
        canReadValues ? 380 : null
      );
      expect(response.performance.currentNetWorth).toBe(
        canReadValues ? 380 : null
      );
    }
  );
});

describe('Portfolio investment and dividend value visibility', () => {
  it.each([
    { canReadValues: false, restricted: false, masked: true },
    { canReadValues: true, restricted: true, masked: true },
    { canReadValues: true, restricted: false, masked: false }
  ])(
    'normalizes only restricted monetary series: %p',
    async ({ canReadValues, restricted, masked }) => {
      const series = [
        { date: '2026-01-01', investment: -0.5 },
        { date: '2026-02-01', investment: 0.25 }
      ];
      const controller = new PortfolioController(
        { getActivities: async () => ({ activities: [] }) } as never,
        { buildFiltersFromQueryParams: () => [] } as never,
        { get: () => false } as never,
        {
          getDividends: () => series,
          getInvestments: async () => ({
            investments: series,
            savingsRate: 0.4,
            streaks: { currentStreak: 2, longestStreak: 3 }
          })
        } as never,
        { calculateDailyPerformance: jest.fn() } as never,
        {
          user: { settings: { settings: { isRestrictedView: restricted } } }
        } as never
      );
      const context = {
        userId: 'visibility-test',
        userSettings: { baseCurrency: 'EUR' },
        scopes: canReadValues
          ? [scopes.portfolioRead, scopes.portfolioReadValues]
          : [scopes.portfolioRead]
      } as never;
      const expected = masked
        ? [
            { date: '2026-01-01', investment: -1 },
            { date: '2026-02-01', investment: 0.5 }
          ]
        : series;

      expect(
        await controller.getDividends(context, { range: 'max' } as never)
      ).toEqual({ dividends: expected });
      const result = await controller.getInvestments(context, {
        range: 'max'
      } as never);
      expect(result.investments).toEqual(expected);
      expect(result.savingsRate).toBe(masked ? null : 0.4);
      expect(result.streaks).toEqual(
        masked
          ? { currentStreak: null, longestStreak: null }
          : { currentStreak: 2, longestStreak: 3 }
      );
      expect(series.map(({ investment }) => investment)).toEqual([-0.5, 0.25]);
    }
  );
});
