import { decodeDataSource } from '@ghostfolio/api/helper/data-source.helper';
import { getXRayRulesSettings } from '@ghostfolio/api/models/rules/rule-settings';
import {
  DEFAULT_CURRENCY,
  DEFAULT_DATE_RANGE,
  DEFAULT_LANGUAGE_CODE
} from '@ghostfolio/common/config';
import { UpdateUserSettingDto } from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { merge } from 'lodash-es';

// Keep the legacy truthiness semantics, including zero and empty strings.
// A nullish-only default would change existing financial settings behavior.
function defaultIfFalsy<T>(value: T, fallback: T): T {
  if (value) {
    return value;
  }

  return fallback;
}

/** Resolve the same defaults as the authenticated user read path. */
export function applyUserSettingsDefaults(settings: UserSettings): void {
  // Set default value for annual interest rate
  settings.annualInterestRate = defaultIfFalsy(settings.annualInterestRate, 5);

  // Set default value for base currency
  settings.baseCurrency = defaultIfFalsy(
    settings.baseCurrency,
    DEFAULT_CURRENCY
  );

  // Set default value for date range
  settings.dateRange =
    settings.viewMode === 'ZEN'
      ? 'max'
      : (settings.dateRange ?? DEFAULT_DATE_RANGE);

  // Set default value for performance calculation type
  settings.performanceCalculationType = defaultIfFalsy(
    settings.performanceCalculationType,
    PerformanceCalculationType.ROAI
  );

  // Set default value for projected total amount
  settings.projectedTotalAmount = defaultIfFalsy(
    settings.projectedTotalAmount,
    0
  );

  // Set default value for safe withdrawal rate
  settings.safeWithdrawalRate = defaultIfFalsy(
    settings.safeWithdrawalRate,
    0.04
  );

  // Set default value for savings rate
  settings.savingsRate = defaultIfFalsy(settings.savingsRate, 0);

  // Set default value for view mode
  settings.viewMode = defaultIfFalsy(settings.viewMode, 'DEFAULT');

  settings.xRayRules = getXRayRulesSettings(settings);
}

/** Apply the existing subscription projection before merging a request. */
export function applyBasicUserSettingsRestrictions(
  settings: UserSettings
): void {
  settings.benchmark = undefined;
  settings.holdingsViewMode = undefined;
  settings.isGhostfolioAiEnabled = undefined;
}

export function mergeUserSettings(
  current: UserSettings,
  data: UpdateUserSettingDto
): UserSettings {
  const userSettings: UserSettings = merge({}, current, data);

  // Targets are a versioned document: arrays and optional preset metadata
  // must be replaced rather than merged with the previous profile.
  if (data.portfolioTargets !== undefined) {
    userSettings.portfolioTargets = data.portfolioTargets;
  }

  if (userSettings['filters.dataSource']) {
    userSettings['filters.dataSource'] = decodeDataSource(
      userSettings['filters.dataSource']
    );
  }

  for (const key in userSettings) {
    if (userSettings[key] === false || userSettings[key] === null) {
      delete userSettings[key];
    }
  }

  return userSettings;
}

/** Start from the latest persisted document, never from a JWT-era snapshot. */
export function prepareUserSettingsUpdate({
  current,
  data,
  subscriptionType
}: {
  current: UserSettings;
  data: UpdateUserSettingDto;
  subscriptionType?: SubscriptionType;
}): UserSettings {
  const settings = merge({}, current);
  applyUserSettingsDefaults(settings);
  if (subscriptionType === SubscriptionType.Basic) {
    applyBasicUserSettingsRestrictions(settings);
  }
  // JwtStrategy applies this default after UserService.user().
  if (!settings.language?.length) {
    settings.language = DEFAULT_LANGUAGE_CODE;
  }
  return mergeUserSettings(settings, data);
}
