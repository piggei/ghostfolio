import type { LineChartItem } from '../line-chart-item.interface';

export interface MarketSentimentResponse {
  sentiment: {
    score: number;
    updatedAt: string;
    stale: boolean;
    historicalData: LineChartItem[];
  } | null;
}
