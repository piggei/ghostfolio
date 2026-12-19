import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { RedisCacheService } from './redis-cache.service';

describe('Manual quote snapshot namespace', () => {
  it('isolates snapshots computed before the MANUAL revision gate without changing opt-out keys', async () => {
    let enabled = false;
    const config = {
      get: (name: string) => {
        if (name === 'GHOSTFOLIO_NG') return true;
        if (name === 'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION')
          return enabled;
        return undefined;
      }
    };
    const cache = new RedisCacheService(
      {
        stores: [{ on: jest.fn() }],
        get: jest.fn().mockResolvedValue('generation')
      } as never,
      config as never,
      { getRevision: jest.fn().mockResolvedValue('durable-test') } as never
    );
    const input = {
      calculationType: PerformanceCalculationType.MWR,
      userCurrency: 'USD',
      userId: 'manual-quote-test'
    };
    const old = await cache.getCurrentPortfolioSnapshotKey(input);
    enabled = true;
    const current = await cache.getCurrentPortfolioSnapshotKey(input);
    expect(current).not.toBe(old);
    expect(await cache.getCurrentPortfolioSnapshotKey(input)).toBe(current);
    enabled = false;
    expect(await cache.getCurrentPortfolioSnapshotKey(input)).toBe(old);
  });
});
