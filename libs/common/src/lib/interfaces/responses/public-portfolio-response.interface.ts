import {
  EnhancedAssetProfile,
  PortfolioDetails,
  PortfolioPosition
} from '@ghostfolio/common/interfaces';
import { Market } from '@ghostfolio/common/types';
import type { Order } from '@ghostfolio/prisma/browser';

export interface PublicPortfolioResponse extends PublicPortfolioResponseV1 {
  alias?: string;
  hasDetails: boolean;
  /** Open positions without a valuation prevent allocation of the whole portfolio. */
  hasIncompleteAllocations?: boolean;
  holdings: (Pick<
    PortfolioPosition,
    | 'dateOfFirstActivity'
    | 'markets'
    | 'netPerformancePercentWithCurrencyEffect'
  > & {
    allocationInPercentage?: number;
    valueInPercentage?: number;
    assetProfile: Omit<
      PortfolioPosition['assetProfile'],
      'assetClass' | 'assetSubClass'
    > &
      Partial<
        Pick<PortfolioPosition['assetProfile'], 'assetClass' | 'assetSubClass'>
      >;
  })[];
  latestActivities: (Pick<
    Order,
    'currency' | 'date' | 'fee' | 'quantity' | 'tax' | 'type' | 'unitPrice'
  > & {
    assetProfile: Pick<
      EnhancedAssetProfile,
      'currency' | 'dataSource' | 'name' | 'symbol'
    >;
    value: number;
    valueInBaseCurrency?: number;
  })[];
  markets?: {
    [key in Market]: Pick<
      NonNullable<PortfolioDetails['markets']>[key],
      'id' | 'valueInPercentage'
    >;
  };
}

interface PublicPortfolioResponseV1 {
  createdAt: Date;
  performance: {
    '1d': {
      relativeChange: number | null;
    };
    max: {
      relativeChange: number | null;
    };
    ytd: {
      relativeChange: number | null;
    };
  };
}
