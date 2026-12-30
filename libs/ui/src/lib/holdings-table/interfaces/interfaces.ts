import { PortfolioPosition } from '@ghostfolio/common/interfaces';

export interface HoldingsTableItem
  extends
    Pick<
      PortfolioPosition,
      'dateOfFirstActivity' | 'netPerformancePercentWithCurrencyEffect'
    >,
    Partial<
      Pick<
        PortfolioPosition,
        | 'allocationInPercentage'
        | 'netPerformanceWithCurrencyEffect'
        | 'quantity'
        | 'valueInBaseCurrency'
        | 'returnTimeBasis'
      >
    > {
  assetProfile: Omit<
    PortfolioPosition['assetProfile'],
    'assetClass' | 'assetSubClass'
  > &
    Partial<
      Pick<PortfolioPosition['assetProfile'], 'assetClass' | 'assetSubClass'>
    >;
}
