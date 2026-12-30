import { isRestrictedView } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';

import 'reflect-metadata';

import { PortfolioController } from './portfolio.controller';

// Keep the actual permission helpers, but control restricted-view policy
// explicitly in this controller unit test.
jest.mock('@ghostfolio/common/permissions', () => ({
  ...jest.requireActual('@ghostfolio/common/permissions'),
  isRestrictedView: jest.fn(() => false)
}));

describe('Portfolio calendar controller access restrictions', () => {
  const periods = [{ startDate: '2026-01-02', endDate: '2026-01-03' }];
  const getCalendarPerformancePercentages = jest.fn(async () => [
    { ...periods[0], percentage: 3.25 }
  ]);

  const calculateDailyPerformance = jest.fn(async () => null);

  const setup = (viewMode: string) =>
    Object.assign(Object.create(PortfolioController.prototype), {
      request: {
        user: {
          settings: { settings: { viewMode } }
        }
      },
      portfolioService: { getCalendarPerformancePercentages },
      dailyNavOrchestratorService: { calculateDailyPerformance }
    }) as PortfolioController;

  beforeEach(() => {
    getCalendarPerformancePercentages.mockClear();
    calculateDailyPerformance.mockClear();
    jest.mocked(isRestrictedView).mockReturnValue(false);
  });

  it('does not disclose percentages without portfolio value scope', async () => {
    const controller = setup('DEFAULT');
    expect(
      await controller.getCalendarPerformance(
        {
          isActive: false,
          scopes: [],
          userId: 'synthetic-user',
          userSettings: {}
        },
        { periods }
      )
    ).toEqual(periods);
    expect(getCalendarPerformancePercentages).not.toHaveBeenCalled();
  });

  it('does not disclose percentages in Zen Mode', async () => {
    const controller = setup('ZEN');
    expect(
      await controller.getCalendarPerformance(
        {
          isActive: false,
          scopes: [scopes.portfolioReadValues],
          userId: 'synthetic-user',
          userSettings: {}
        },
        { periods }
      )
    ).toEqual(periods);
    expect(getCalendarPerformancePercentages).not.toHaveBeenCalled();
  });
  it('allows percentages in presenter mode with value scope', async () => {
    jest.mocked(isRestrictedView).mockReturnValue(true);
    const controller = setup('DEFAULT');
    expect(
      await controller.getCalendarPerformance(
        {
          isActive: false,
          scopes: [scopes.portfolioReadValues],
          userId: 'synthetic-user',
          userSettings: {}
        },
        { periods }
      )
    ).toEqual([{ ...periods[0], percentage: 3.25 }]);
    expect(getCalendarPerformancePercentages).toHaveBeenCalledWith({
      periods,
      userId: 'synthetic-user'
    });
  });

  it.each([
    {
      label: 'presenter mode',
      viewMode: 'DEFAULT',
      restricted: true,
      accessScopes: [scopes.portfolioReadValues]
    },
    {
      label: 'Zen mode',
      viewMode: 'ZEN',
      restricted: false,
      accessScopes: [scopes.portfolioReadValues]
    },
    {
      label: 'access without value scope',
      viewMode: 'DEFAULT',
      restricted: false,
      accessScopes: [scopes.portfolioRead]
    }
  ])(
    'does not disclose monetary PnL in $label',
    async ({ viewMode, restricted, accessScopes }) => {
      jest.mocked(isRestrictedView).mockReturnValue(restricted);

      const controller = setup(viewMode);

      expect(
        await controller.getDailyPerformance(
          {
            isActive: false,
            scopes: accessScopes,
            userId: 'synthetic-user',
            userSettings: {}
          },
          periods[0]
        )
      ).toBeNull();

      expect(calculateDailyPerformance).not.toHaveBeenCalled();
    }
  );

  it('delegates to the service when reading values is permitted', async () => {
    const controller = setup('DEFAULT');
    expect(
      await controller.getCalendarPerformance(
        {
          isActive: false,
          scopes: [scopes.portfolioReadValues],
          userId: 'synthetic-user',
          userSettings: {}
        },
        { periods }
      )
    ).toEqual([{ ...periods[0], percentage: 3.25 }]);
    expect(getCalendarPerformancePercentages).toHaveBeenCalledWith({
      periods,
      userId: 'synthetic-user'
    });
  });
});
