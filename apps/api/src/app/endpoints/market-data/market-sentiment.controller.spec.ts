import { CnnMarketSentimentService } from '@ghostfolio/api/services/market-sentiment/cnn-market-sentiment.service';
import type { RequestWithUser } from '@ghostfolio/common/types';

import { MarketSentimentController } from './market-sentiment.controller';

describe('MarketSentimentController', () => {
  const get = jest.fn();
  const controller = (viewMode: string) => new MarketSentimentController(
    { get } as unknown as CnnMarketSentimentService,
    { user: { settings: { settings: { viewMode } } } } as unknown as RequestWithUser
  );

  beforeEach(() => get.mockReset());

  it('does not call the provider in Zen mode', async () => {
    expect(await controller('ZEN').getMarketSentiment()).toEqual({ sentiment: null });
    expect(get).not.toHaveBeenCalled();
  });

  it('returns the provider response without modifying it', async () => {
    const data = { score: 0, stale: false, historicalData: [], updatedAt: '2026-12-24T18:00:00Z' };
    get.mockResolvedValue(data);
    expect(await controller('DEFAULT').getMarketSentiment()).toEqual({ sentiment: data });
  });

  it('returns an explicit null when disabled or unavailable', async () => {
    get.mockResolvedValue(undefined);
    expect(await controller('DEFAULT').getMarketSentiment()).toEqual({ sentiment: null });
  });
});
