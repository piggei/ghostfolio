import type {
  PortfolioTargetsSettings,
  XRayRulesSettings
} from '@ghostfolio/common/interfaces';
import type { SpookyfolioSettings } from '@ghostfolio/common/interfaces/user-settings.interface';
import { isValidPortfolioTargetsSettings } from '@ghostfolio/common/portfolio-targets/portfolio-targets-validation';
import type {
  ColorScheme,
  DateRange,
  HoldingsViewMode,
  ViewMode
} from '@ghostfolio/common/types';
import type { BenchmarkComparisonMode } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
import { IsCurrencyCode } from '@ghostfolio/common/validators/is-currency-code';

import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  ValidateBy,
  ValidateIf
} from 'class-validator';
import { eachYearOfInterval, format } from 'date-fns';

export class UpdateUserSettingDto {
  @IsNumber()
  @IsOptional()
  annualInterestRate?: number;

  @IsCurrencyCode()
  @IsOptional()
  baseCurrency?: string;

  @IsString()
  @IsOptional()
  benchmark?: string;

  @IsIn([
    'TRADITIONAL',
    'ACTIVITY_MATCHED_ROI',
    'ACTIVITY_MATCHED_ROAI',
    'ACTIVITY_MATCHED_MWR',
    'ACTIVITY_MATCHED_TWR'
  ] as BenchmarkComparisonMode[])
  @IsOptional()
  benchmarkComparisonMode?: BenchmarkComparisonMode;

  @IsIn(['DARK', 'LIGHT'] as ColorScheme[])
  @IsOptional()
  colorScheme?: ColorScheme;

  @IsIn([
    '1d',
    '1y',
    '5y',
    'max',
    'mtd',
    'wtd',
    'ytd',
    ...eachYearOfInterval({ end: new Date(), start: new Date(0) }).map(
      (date) => {
        return format(date, 'yyyy');
      }
    )
  ] as DateRange[])
  @IsOptional()
  dateRange?: DateRange;

  @IsNumber()
  @IsOptional()
  emergencyFund?: number;

  @IsArray()
  @IsOptional()
  'filters.accounts'?: string[] | null;

  @IsArray()
  @IsOptional()
  'filters.assetClasses'?: string[] | null;

  @IsString()
  @IsOptional()
  'filters.dataSource'?: string | null;

  @IsString()
  @IsOptional()
  'filters.symbol'?: string | null;

  @IsArray()
  @IsOptional()
  'filters.tags'?: string[] | null;

  @IsBoolean()
  @IsOptional()
  hideFearAndGreedIndex?: boolean;

  @IsBoolean()
  @IsOptional()
  hideOverviewHoldings?: boolean;

  @IsBoolean()
  @IsOptional()
  hidePnlCalendar?: boolean;

  @IsIn(['CHART', 'TABLE'] as HoldingsViewMode[])
  @IsOptional()
  holdingsViewMode?: HoldingsViewMode;

  /** @deprecated Retained for backward compatibility. */
  @IsBoolean()
  @IsOptional()
  isExperimentalFeatures?: boolean;

  @IsBoolean()
  @IsOptional()
  isGhostfolioAiEnabled?: boolean;

  @IsBoolean()
  @IsOptional()
  isRestrictedView?: boolean;

  @IsString()
  @IsOptional()
  language?: string;

  @IsString()
  @IsOptional()
  locale?: string;

  @IsEnum(PerformanceCalculationType)
  @IsOptional()
  performanceCalculationType?: PerformanceCalculationType;

  /** Desired asset-class allocation and tolerance for the global portfolio. */
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @ValidateBy({
    name: 'isValidPortfolioTargetsSettings',
    validator: {
      validate: isValidPortfolioTargetsSettings,
      defaultMessage: () =>
        'portfolioTargets must contain one valid global target allocation'
    }
  })
  portfolioTargets?: PortfolioTargetsSettings;

  /**
   * The target financial amount the user aims to reach before retiring.
   * Can be explicitly set to null to clear the value and calculate it dynamically.
   */
  @IsNumber()
  @IsOptional()
  projectedTotalAmount?: number | null;

  /**
   * The target date when the user plans to retire.
   * Can be explicitly set to null to clear the value and calculate it dynamically.
   */
  @IsISO8601()
  @IsOptional()
  retirementDate?: string | null;

  @IsNumber()
  @IsOptional()
  safeWithdrawalRate?: number;

  @IsNumber()
  @IsOptional()
  savingsRate?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @ValidateBy({
    name: 'isValidSpookyfolioSettings',
    validator: {
      validate: (value: unknown) =>
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.entries(value).every(([key, entry]) => {
          return (
            ['showPnl', 'showTargets'].includes(key) &&
            typeof entry === 'boolean'
          );
        })
    }
  })
  spookyfolio?: SpookyfolioSettings;

  @IsIn(['DEFAULT', 'ZEN'] as ViewMode[])
  @IsOptional()
  viewMode?: ViewMode;

  @IsOptional()
  xRayRules?: XRayRulesSettings;
}
