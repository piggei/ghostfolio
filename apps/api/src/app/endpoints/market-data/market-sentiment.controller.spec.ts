import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { CnnMarketSentimentService } from '@ghostfolio/api/services/market-sentiment/cnn-market-sentiment.service';
import type { RequestWithUser } from '@ghostfolio/common/types';

import { MarketSentimentController } from './market-sentiment.controller';

jest.mock(
  '@ghostfolio/api/services/market-sentiment/cnn-market-sentiment.service',
  () => {
    return { CnnMarketSentimentService: jest.fn() };
  }
);

describe('MarketSentimentController', () => {
  const get = jest.fn();
  const controller = (
    viewMode: string,
    hideFearAndGreedIndex = false,
    ng = true,
    mode: 'OFF' | 'LEGACY' | 'CNN' = 'CNN'
  ) =>
    new MarketSentimentController(
      { get } as unknown as CnnMarketSentimentService,
      {
        user: { settings: { settings: { viewMode, hideFearAndGreedIndex } } }
      } as unknown as RequestWithUser,
      {
        get: () => ng,
        getFearAndGreedMode: () => mode
      } as unknown as ConfigurationService
    );

  beforeEach(() => get.mockReset());

  it.each(['OFF', 'LEGACY'] as const)(
    'does not call CNN in %s mode',
    async (mode) => {
      expect(
        await controller('DEFAULT', false, true, mode).getMarketSentiment()
      ).toEqual({ sentiment: null });
      expect(get).not.toHaveBeenCalled();
    }
  );

  it('does not call the provider in Zen mode', async () => {
    expect(await controller('ZEN').getMarketSentiment()).toEqual({
      sentiment: null
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('returns the provider response without modifying it', async () => {
    const data = {
      score: 0,
      stale: false,
      historicalData: [],
      updatedAt: '2026-12-24T18:00:00Z'
    };
    get.mockResolvedValue(data);
    expect(await controller('DEFAULT').getMarketSentiment()).toEqual({
      sentiment: data
    });
  });

  it('returns an explicit null when disabled or unavailable', async () => {
    get.mockResolvedValue(undefined);
    expect(await controller('DEFAULT').getMarketSentiment()).toEqual({
      sentiment: null
    });
  });

  it('does not request CNN for a hidden NG preference', async () => {
    expect(await controller('DEFAULT', true).getMarketSentiment()).toEqual({
      sentiment: null
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('ignores the NG-specific preference in standard mode', async () => {
    get.mockResolvedValue(undefined);
    await controller('DEFAULT', true, false).getMarketSentiment();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
