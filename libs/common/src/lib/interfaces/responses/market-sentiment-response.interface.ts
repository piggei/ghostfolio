import type { MarketSentimentSource } from '../../types/fear-and-greed-index.type';
import type { LineChartItem } from '../line-chart-item.interface';

export interface MarketSentimentResponse {
  sentiment: {
    score: number;
    source?: MarketSentimentSource;
    updatedAt: string;
    stale: boolean;
    historicalData: LineChartItem[];
  } | null;
}
