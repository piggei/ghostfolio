export interface HistoricalDataItem {
  averagePrice?: number;
  date: string;
  dividendInBaseCurrency?: number;
  dividendInPercentageWithCurrencyEffect?: number;
  grossPerformancePercent?: number;
  investmentValueWithCurrencyEffect?: number;
  marketPrice?: number;
  netPerformance?: number;
  netPerformanceInPercentage?: number | null;
  netPerformanceInPercentageWithCurrencyEffect?: number | null;
  netPerformanceWithCurrencyEffect?: number;
  netWorth?: number;
  netWorthInPercentage?: number;
  quantity?: number;
  totalCashInBaseCurrency?: number;
  totalInvestment?: number;
  totalInvestmentValueWithCurrencyEffect?: number;
  value?: number;
  valueInPercentage?: number;
  valueWithCurrencyEffect?: number;
}
