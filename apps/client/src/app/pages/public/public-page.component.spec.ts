import { PublicPortfolioResponse } from '@ghostfolio/common/interfaces';

import { GfPublicPageComponent } from './public-page.component';

jest.mock(
  '@ghostfolio/ui/portfolio-proportion-chart/portfolio-proportion-chart.component',
  () => ({ GfPortfolioProportionChartComponent: class {} })
);
jest.mock('@ghostfolio/ui/world-map-chart', () => ({
  GfWorldMapChartComponent: class {}
}));

describe('Public portfolio allocation availability', () => {
  it('keeps holdings with missing allocations out of the proportion data', () => {
    const details = {
      hasIncompleteAllocations: true,
      holdings: [
        { assetProfile: { dataSource: 'YAHOO', symbol: 'ABC' } },
        { assetProfile: { dataSource: 'YAHOO', symbol: 'DEF' } }
      ]
    } as PublicPortfolioResponse;
    const page = Object.assign(Object.create(GfPublicPageComponent.prototype), {
      publicPortfolioDetails: details
    }) as {
      initializeAnalysisData: () => void;
      holdings: PublicPortfolioResponse['holdings'];
      positions: Record<string, unknown>;
    };

    page.initializeAnalysisData();

    expect(page.holdings).toEqual(details.holdings);
    expect(page.positions).toEqual({});
  });
});
