import {
  PortfolioPosition,
  PortfolioSummary
} from '@ghostfolio/common/interfaces';
import { Market, MarketAdvanced } from '@ghostfolio/common/types';

export interface PortfolioDetails {
  accounts: {
    [id: string]: {
      balance: number;
      /** Null indicates a cash projection whose exchange rate is missing. */
      cashValueInBaseCurrency?: number | null;
      cashValueInPercentage?: number;
      currency?: string | null;
      hasMissingExchangeRate?: boolean;
      name?: string | null;
      /** Only set if the activities are filtered by a single holding */
      quantity?: number;
      /** Known portion. Absent when no part can be valued. */
      valueInBaseCurrency?: number;
      valueInPercentage?: number;
    };
  };
  createdAt: Date;
  holdings: PortfolioPosition[];
  markets?: {
    [key in Market]: {
      id: Market;
      valueInBaseCurrency?: number;
      valueInPercentage: number;
    };
  };
  marketsAdvanced?: {
    [key in MarketAdvanced]: {
      id: MarketAdvanced;
      valueInBaseCurrency?: number;
      valueInPercentage: number;
    };
  };
  platforms: {
    [id: string]: {
      balance: number;
      cashValueInBaseCurrency?: number;
      cashValueInPercentage?: number;
      currency?: string | null;
      hasMissingExchangeRate?: boolean;
      name?: string | null;
      /** Known portion. Absent when no part can be valued. */
      valueInBaseCurrency?: number;
      valueInPercentage?: number;
    };
  };
  summary?: PortfolioSummary;
}
