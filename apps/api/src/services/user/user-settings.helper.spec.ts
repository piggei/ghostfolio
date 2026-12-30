import {
  DEFAULT_CURRENCY,
  DEFAULT_DATE_RANGE,
  DEFAULT_LANGUAGE_CODE
} from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { prepareUserSettingsUpdate } from './user-settings.helper';

describe('prepareUserSettingsUpdate', () => {
  it('applies the authenticated defaults to a missing settings document', () => {
    const current: UserSettings = {};
    expect(prepareUserSettingsUpdate({ current, data: {} })).toMatchObject({
      annualInterestRate: 5,
      baseCurrency: DEFAULT_CURRENCY,
      dateRange: DEFAULT_DATE_RANGE,
      language: DEFAULT_LANGUAGE_CODE,
      performanceCalculationType: PerformanceCalculationType.ROAI,
      projectedTotalAmount: 0,
      safeWithdrawalRate: 0.04,
      savingsRate: 0,
      viewMode: 'DEFAULT',
      xRayRules: expect.objectContaining({
        AssetClassClusterRiskEquity: expect.objectContaining({
          isActive: true
        })
      })
    });
    expect(current).toEqual({});
  });

  it('preserves legacy falsy defaults without changing explicit PUT values', () => {
    const current: UserSettings = {
      annualInterestRate: 0,
      baseCurrency: '',
      projectedTotalAmount: 0,
      safeWithdrawalRate: 0,
      savingsRate: 0
    };
    expect(prepareUserSettingsUpdate({ current, data: {} })).toMatchObject({
      annualInterestRate: 5,
      baseCurrency: DEFAULT_CURRENCY,
      projectedTotalAmount: 0,
      safeWithdrawalRate: 0.04,
      savingsRate: 0
    });
    expect(
      prepareUserSettingsUpdate({
        current,
        data: { annualInterestRate: 0, safeWithdrawalRate: 0 }
      })
    ).toMatchObject({ annualInterestRate: 0, safeWithdrawalRate: 0 });
    expect(current.annualInterestRate).toBe(0);
    expect(current.safeWithdrawalRate).toBe(0);
  });

  it('uses the latest base settings when resolving derived X-Ray defaults', () => {
    const saved = prepareUserSettingsUpdate({
      current: { baseCurrency: 'EUR', locale: 'it-IT', viewMode: 'ZEN' },
      data: { colorScheme: 'DARK' }
    });
    expect(saved).toMatchObject({
      baseCurrency: 'EUR',
      locale: 'it-IT',
      dateRange: 'max',
      colorScheme: 'DARK',
      xRayRules: expect.objectContaining({
        AssetClassClusterRiskEquity: expect.objectContaining({
          baseCurrency: 'EUR',
          locale: 'it-IT'
        })
      })
    });
  });

  it('retains the existing Basic subscription projection', () => {
    const current: UserSettings = {
      benchmark: 'benchmark-id',
      holdingsViewMode: 'CHART',
      isGhostfolioAiEnabled: true,
      performanceCalculationType: PerformanceCalculationType.TWR
    };
    const saved = prepareUserSettingsUpdate({
      current,
      data: { locale: 'it-IT' },
      subscriptionType: SubscriptionType.Basic
    });
    expect(saved.benchmark).toBeUndefined();
    expect(saved.holdingsViewMode).toBeUndefined();
    expect(saved.isGhostfolioAiEnabled).toBeUndefined();
    expect(saved.performanceCalculationType).toBe(
      PerformanceCalculationType.TWR
    );
    expect(current.benchmark).toBe('benchmark-id');
    expect(current.isGhostfolioAiEnabled).toBe(true);
  });

  it('retains Premium preferences and the NG behavior of the legacy flag', () => {
    expect(
      prepareUserSettingsUpdate({
        current: {
          benchmark: 'benchmark-id',
          holdingsViewMode: 'CHART',
          isGhostfolioAiEnabled: true,
          isExperimentalFeatures: true,
          performanceCalculationType: PerformanceCalculationType.TWR
        },
        data: { isExperimentalFeatures: false },
        subscriptionType: SubscriptionType.Premium
      })
    ).toMatchObject({
      benchmark: 'benchmark-id',
      holdingsViewMode: 'CHART',
      isGhostfolioAiEnabled: true,
      performanceCalculationType: PerformanceCalculationType.TWR
    });
  });

  it('applies only the explicit reset while retaining nested false values', () => {
    const current: UserSettings = {
      hidePnlCalendar: true,
      retirementDate: '2030-01-01',
      spookyfolio: { showPnl: true, showTargets: false }
    };
    const saved = prepareUserSettingsUpdate({
      current,
      data: {
        hidePnlCalendar: false,
        retirementDate: null,
        spookyfolio: { showPnl: false }
      }
    });
    expect(saved).not.toHaveProperty('hidePnlCalendar');
    expect(saved).not.toHaveProperty('retirementDate');
    expect(saved.spookyfolio).toEqual({
      showPnl: false,
      showTargets: false
    });
    expect(current.spookyfolio.showPnl).toBe(true);
  });
});
