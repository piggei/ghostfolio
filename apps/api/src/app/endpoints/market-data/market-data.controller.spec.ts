/**
 * @jest-environment <rootDir>/jest-environment-tz.js
 * @jest-environment-options {"timeZone": "UTC"}
 */
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { SymbolService } from '@ghostfolio/api/services/symbol/symbol.service';
import { permissions } from '@ghostfolio/common/permissions';
import type { RequestWithUser } from '@ghostfolio/common/types';

import { ConflictException } from '@nestjs/common';

import { MarketDataController } from './market-data.controller';

describe('MarketDataController', () => {
  let marketDataController: MarketDataController;
  let updateMany: jest.Mock;
  let captureSplitWriteFence: jest.Mock;
  let getSymbolProfiles: jest.Mock;
  let market: {
    isSplitCoordinationEnabled: boolean;
    updateMany: jest.Mock;
    captureSplitWriteFence: jest.Mock;
  };

  beforeEach(() => {
    updateMany = jest.fn().mockResolvedValue([]);
    captureSplitWriteFence = jest.fn();
    getSymbolProfiles = jest.fn().mockResolvedValue([{}]);
    market = {
      isSplitCoordinationEnabled: false,
      updateMany,
      captureSplitWriteFence
    };

    marketDataController = new MarketDataController(
      market as unknown as MarketDataService,
      {
        user: {
          permissions: [
            permissions.createMarketData,
            permissions.updateMarketData
          ]
        }
      } as unknown as RequestWithUser,
      {
        getSymbolProfiles
      } as unknown as SymbolProfileService,
      {} as SymbolService
    );
  });

  describe('updateMarketData', () => {
    const updateMarketData = (dates: string[]) => {
      return marketDataController.updateMarketData(
        {
          marketData: dates.map((date) => {
            return { date, marketPrice: 100 };
          })
        },
        'MANUAL',
        'GF_TEST'
      );
    };

    it('binds the authorized profile to the captured write fence', async () => {
      market.isSplitCoordinationEnabled = true;
      const basis = [
        {
          dataSource: 'MANUAL',
          symbol: 'GF_TEST',
          profileId: 'p',
          generation: null,
          pending: false
        }
      ];
      captureSplitWriteFence.mockResolvedValue(basis);
      getSymbolProfiles.mockResolvedValue([{ id: 'p' }]);
      await updateMarketData(['2026-11-08']);
      expect(captureSplitWriteFence).toHaveBeenCalledWith([
        { dataSource: 'MANUAL', symbol: 'GF_TEST' }
      ]);
      expect(captureSplitWriteFence.mock.invocationCallOrder[0]).toBeLessThan(
        getSymbolProfiles.mock.invocationCallOrder[0]
      );
      expect(updateMany.mock.calls[0][0].writeFence).toBe(basis);
    });

    it('rejects a changed profile identity before writing market data', async () => {
      market.isSplitCoordinationEnabled = true;
      captureSplitWriteFence.mockResolvedValue([
        {
          dataSource: 'MANUAL',
          symbol: 'GF_TEST',
          profileId: 'old',
          generation: null,
          pending: false
        }
      ]);
      getSymbolProfiles.mockResolvedValue([{ id: 'new' }]);
      await expect(updateMarketData(['2026-11-08'])).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['a date', '2026-11-08'],
      ['a timestamp at midnight (UTC)', '2026-11-08T00:00:00.000Z'],
      ['a timestamp during the day', '2026-11-08T11:13:54.146Z']
    ])('stores %s at midnight (UTC)', async (_, date) => {
      await updateMarketData([date]);

      expect(updateMany.mock.calls[0][0].data).toEqual([
        {
          dataSource: 'MANUAL',
          date: new Date('2026-11-08T00:00:00.000Z'),
          marketPrice: 100,
          state: 'CLOSE',
          symbol: 'GF_TEST'
        }
      ]);
    });

    it('does not delete a canonical UTC observation', async () => {
      await updateMarketData(['2026-11-08T00:00:00.000Z']);

      expect(updateMany.mock.calls[0][0]).not.toHaveProperty('whereToDelete');
    });

    it('deletes only an explicitly identified legacy timestamp', async () => {
      const timestamp = '2026-11-08T11:13:54.146Z';

      await updateMarketData([timestamp]);

      expect(updateMany.mock.calls[0][0].whereToDelete).toEqual({
        dataSource: 'MANUAL',
        symbol: 'GF_TEST',
        date: { in: [new Date(timestamp)] }
      });
    });

    it('does not delete canonical dates in mixed UTC updates', async () => {
      const timestamp = '2026-11-09T11:13:54.146Z';

      await updateMarketData([
        '2026-11-08',
        timestamp,
        '2026-11-10T00:00:00.000Z'
      ]);

      expect(updateMany.mock.calls[0][0].whereToDelete).toEqual({
        dataSource: 'MANUAL',
        symbol: 'GF_TEST',
        date: { in: [new Date(timestamp)] }
      });
    });

    it('does not delete any item', async () => {
      await updateMarketData(['2026-11-08']);

      expect(updateMany.mock.calls[0][0]).not.toHaveProperty('whereToDelete');
    });
  });
});
