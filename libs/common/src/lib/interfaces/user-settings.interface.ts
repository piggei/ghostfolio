import { XRayRulesSettings } from '@ghostfolio/common/interfaces/x-ray-rules-settings.interface';
import {
  ColorScheme,
  DateRange,
  HoldingsViewMode,
  ViewMode
} from '@ghostfolio/common/types';
import type { BenchmarkComparisonMode } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
import { AssetClass } from '@ghostfolio/prisma/enums';

import { PortfolioTargetsSettings } from './portfolio-targets.interface';

export interface SpookyfolioSettings {
  showPnl?: boolean;
  showTargets?: boolean;
}

export interface UserSettings {
  annualInterestRate?: number;
  baseCurrency?: string;
  benchmark?: string;
  benchmarkComparisonMode?: BenchmarkComparisonMode;
  colorScheme?: ColorScheme;
  dateRange?: DateRange;
  emergencyFund?: number;
  'filters.accounts'?: string[];
  'filters.assetClasses'?: AssetClass[];
  'filters.dataSource'?: string;
  'filters.symbol'?: string;
  'filters.tags'?: string[];
  hideFearAndGreedIndex?: boolean;
  hideOverviewHoldings?: boolean;
  hidePnlCalendar?: boolean;
  holdingsViewMode?: HoldingsViewMode;
  /** @deprecated Retained for backward compatibility. */
  isExperimentalFeatures?: boolean;
  isGhostfolioAiEnabled?: boolean;
  isRestrictedView?: boolean;
  language?: string;
  locale?: string;
  performanceCalculationType?: PerformanceCalculationType;
  portfolioTargets?: PortfolioTargetsSettings;
  projectedTotalAmount?: number;
  retirementDate?: string;
  safeWithdrawalRate?: number;
  savingsRate?: number;
  spookyfolio?: SpookyfolioSettings;
  viewMode?: ViewMode;
  xRayRules?: XRayRulesSettings;
}
