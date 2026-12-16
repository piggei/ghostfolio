import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';

import { DataSource } from '@prisma/client';

import { CurrentRateService } from './current-rate.service';

describe('CurrentRateService accounting dates', () => {
  const item = {
    dataSource: DataSource.YAHOO,
    symbol: 'TEST'
  };

  const getQuotes = jest.fn();
  const getRangeCount = jest.fn();

  let service: CurrentRateService;

  beforeEach(() => {
    jest.useFakeTimers();

    getQuotes.mockReset().mockResolvedValue({
      [getAssetProfileIdentifier(item)]: {
        marketPrice: 123
      }
    });

    getRangeCount.mockReset().mockResolvedValue(0);

    service = new CurrentRateService(
      {} as ActivitiesService,
      { getQuotes } as unknown as DataProviderService,
      { getRangeCount } as unknown as MarketDataService
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    [2026, 11, 16, 0, 0],
    [2026, 11, 16, 0, 1],
    [2026, 11, 16, 23, 59],
    [2026, 2, 8, 0, 1],
    [2026, 2, 8, 12, 0],
    [2026, 2, 29, 0, 1],
    [2026, 2, 29, 12, 0],
    [2026, 9, 25, 0, 1],
    [2026, 9, 25, 12, 0],
    [2026, 10, 1, 0, 1],
    [2026, 10, 1, 12, 0]
  ])(
    'preserves accounting date %i-%i-%i at %i:%i',
    async (year, month, day, hour, minute) => {
      jest.setSystemTime(new Date(year, month, day, hour, minute));

      const today = new Date(Date.UTC(year, month, day));
      const tomorrow = new Date(Date.UTC(year, month, day + 1));
      const yesterday = new Date(Date.UTC(year, month, day - 1));

      const result = await service.getValues({
        assetProfileIdentifiersWithQuotes: [item],
        dataGatheringItems: [item],
        dateQuery: {
          gte: today,
          lt: tomorrow
        }
      });

      expect(getQuotes).toHaveBeenCalledTimes(1);

      expect(result.values).toEqual([
        {
          ...item,
          date: today,
          marketPrice: 123
        }
      ]);

      getQuotes.mockClear();

      const historical = await service.getValues({
        assetProfileIdentifiersWithQuotes: [item],
        dataGatheringItems: [item],
        dateQuery: {
          gte: yesterday,
          lt: today
        }
      });

      expect(getQuotes).not.toHaveBeenCalled();
      expect(historical.values).toEqual([]);
    }
  );
});
