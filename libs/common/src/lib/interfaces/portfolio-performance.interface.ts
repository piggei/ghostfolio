export interface PortfolioPerformance {
  /** Optional presentation metadata from the actual backend calculation path. */
  calculationMode?: 'PATRIMONIAL' | 'LEGACY' | 'UNAVAILABLE';
  returnTimeBasis?: 'PERIOD' | 'ANNUALIZED' | 'UNAVAILABLE';
  annualizedPerformancePercent?: number | null;
  currentNetWorth?: number;
  totalCashInBaseCurrency?: number;
  currentValueInBaseCurrency: number;
  dividendInBaseCurrency: number;
  dividendPercentageWithCurrencyEffect?: number;
  netPerformance: number;
  netPerformancePercentage: number | null;
  netPerformancePercentageWithCurrencyEffect: number | null;
  netPerformanceWithCurrencyEffect: number;
  totalInvestment: number;
  totalInvestmentValueWithCurrencyEffect: number;
}
