import { FireWealth } from './fire-wealth.interface';
import { PortfolioPerformance } from './portfolio-performance.interface';

export interface PortfolioSummary extends PortfolioPerformance {
  /**
   * Independently converted account balances in the user's base currency,
   * before emergency-fund adjustments. Follows account selection and excludes
   * accounts/cash excluded from analysis (NG includeCashInPortfolio preference);
   * does not follow asset/symbol/tag filters.
   * Absent when a required exchange rate is missing or on older servers.
   * Null when financial values are masked.
   */
  accountCashInBaseCurrency?: number | null;
  activityCount: number;
  annualizedPerformancePercent: number | null;
  annualizedPerformancePercentWithCurrencyEffect: number | null;
  cash?: number;
  dateOfFirstActivity?: Date;
  dividendYieldPercent: number;
  dividendYieldPercentWithCurrencyEffect: number;
  emergencyFund: {
    assets: number;
    cash: number;
    total: number;
  };
  excludedAccountsAndActivities: number;
  fees: number;
  filteredValueInBaseCurrency?: number;
  filteredValueInPercentage?: number;
  fireWealth: FireWealth;
  grossPerformance: number;
  grossPerformanceWithCurrencyEffect: number;
  hasMissingExchangeRates?: boolean;
  interestInBaseCurrency: number;
  liabilitiesInBaseCurrency: number;
  totalAssetsInBaseCurrency: number;
  totalBuy: number;
  totalCashInBaseCurrency: number;
  totalSell: number;
  totalValueInBaseCurrency?: number;
}
