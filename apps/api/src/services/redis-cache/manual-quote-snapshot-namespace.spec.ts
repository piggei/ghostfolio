import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { createHash } from 'node:crypto';

import { RedisCacheService } from './redis-cache.service';

describe('Manual quote snapshot namespace', () => {
  it('isolates snapshots computed before the MANUAL revision gate without changing opt-out keys', async () => {
    let enabled = false;
    let ng = true;
    const config = {
      get: (name: string) => {
        if (name === 'GHOSTFOLIO_NG') return ng;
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
    const hash = (value: unknown) =>
      createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const prefix = `portfolio-valuation-v3-${createHash('sha256').update(input.userId).digest('hex')}-generation-`;
    const legacyNgKey =
      prefix +
      hash([
        input.calculationType,
        [],
        input.userCurrency,
        false,
        'durable-test',
        ['ng-fx-certification-v1']
      ]);
    expect(old).not.toBe(legacyNgKey);
    expect(old).toBe(
      prefix +
        hash([
          input.calculationType,
          [],
          input.userCurrency,
          false,
          'durable-test',
          ['ng-fx-certification-v1', 'ng-historical-fx-causal-v2']
        ])
    );
    enabled = true;
    const current = await cache.getCurrentPortfolioSnapshotKey(input);
    expect(current).not.toBe(old);
    expect(await cache.getCurrentPortfolioSnapshotKey(input)).toBe(current);
    enabled = false;
    expect(await cache.getCurrentPortfolioSnapshotKey(input)).toBe(old);
    ng = false;
    expect(await cache.getCurrentPortfolioSnapshotKey(input)).toBe(
      prefix + hash([input.calculationType, [], input.userCurrency, false])
    );
  });
});
