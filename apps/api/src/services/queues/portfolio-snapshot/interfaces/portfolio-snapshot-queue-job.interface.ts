import type { PortfolioResponseFxCapture } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { Filter } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

export interface PortfolioSnapshotQueueJob {
  calculationType: PerformanceCalculationType;
  filters: Filter[];
  fxContext?: PortfolioResponseFxCapture;
  userCurrency: string;
  userId: string;
  withHiddenCash?: boolean;
}
