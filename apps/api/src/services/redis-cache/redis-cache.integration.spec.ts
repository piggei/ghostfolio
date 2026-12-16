import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Test, TestingModule } from '@nestjs/testing';

import { RedisCacheModule } from './redis-cache.module';
import { RedisCacheService } from './redis-cache.service';

const enabled = process.env.REDIS_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Portfolio snapshot cache with real Redis',
  () => {
    let module: TestingModule;
    let cache: RedisCacheService;

    const userId = 'timezone-cache-test';

    const scope = {
      userId,
      calculationType: PerformanceCalculationType.ROAI
    };

    beforeAll(async () => {
      if (
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '6380' ||
        process.env.REDIS_DB !== '0'
      ) {
        throw new Error('Isolated Redis test instance required');
      }

      module = await Test.createTestingModule({
        imports: [RedisCacheModule]
      }).compile();

      await module.init();

      cache = module.get(RedisCacheService);

      expect(await cache.isHealthy()).toBe(true);
    });

    afterAll(async () => {
      await module?.close();
    });

    it('isolates legacy and versioned snapshots', async () => {
      const legacy = `portfolio-snapshot-${userId}-ROAI`;
      const current = cache.getPortfolioSnapshotKey(scope);

      expect(current).toContain('-v2-');

      await cache.set(legacy, 'legacy', 60000);

      expect(await cache.get(current)).toBeUndefined();

      const payload = JSON.stringify({
        historicalData: [{ netWorth: 1000 }],
        exchangeRates: { EURUSD: null }
      });

      await cache.set(current, payload, 60000);

      expect(await cache.get(current)).toBe(payload);
      expect(await cache.get(legacy)).toBe('legacy');
    });

    it('isolates calculation methods, filters and cash views', async () => {
      const keys = [
        cache.getPortfolioSnapshotKey(scope),
        cache.getPortfolioSnapshotKey({
          ...scope,
          calculationType: PerformanceCalculationType.ROI
        }),
        cache.getPortfolioSnapshotKey({
          ...scope,
          calculationType: PerformanceCalculationType.TWR
        }),
        cache.getPortfolioSnapshotKey({
          ...scope,
          calculationType: PerformanceCalculationType.MWR
        }),
        cache.getPortfolioSnapshotKey({
          ...scope,
          withHiddenCash: true
        }),
        cache.getPortfolioSnapshotKey({
          ...scope,
          filters: [{ type: 'ACCOUNT', id: 'account-one' }]
        }),
        cache.getPortfolioSnapshotKey({
          ...scope,
          filters: [{ type: 'ACCOUNT', id: 'account-two' }]
        })
      ];

      expect(new Set(keys).size).toBe(keys.length);

      for (const [index, key] of keys.entries()) {
        await cache.set(key, String(index), 60000);
      }

      for (const [index, key] of keys.entries()) {
        expect(await cache.get(key)).toBe(String(index));
      }
    });

    it('expires temporary snapshots', async () => {
      const key = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: 'timezone-expiration-test'
      });

      await cache.set(key, 'temporary', 1000);

      expect(await cache.get(key)).toBe('temporary');

      const deadline = Date.now() + 5000;

      while ((await cache.get(key)) !== undefined && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(await cache.get(key)).toBeUndefined();
    });

    it('invalidates both versions without affecting other users or quotes', async () => {
      const legacy = `portfolio-snapshot-${userId}-ROAI`;
      const current = cache.getPortfolioSnapshotKey(scope);

      const hidden = cache.getPortfolioSnapshotKey({
        ...scope,
        withHiddenCash: true
      });

      const other = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: 'another-timezone-user'
      });

      const quote = 'quote-timezone-test';

      for (const key of [legacy, current, hidden, other, quote]) {
        await cache.set(key, key, 60000);
      }

      await cache.removePortfolioSnapshotsByUserId({ userId });

      expect(await cache.get(legacy)).toBeUndefined();
      expect(await cache.get(current)).toBeUndefined();
      expect(await cache.get(hidden)).toBeUndefined();

      expect(await cache.get(other)).toBe(other);
      expect(await cache.get(quote)).toBe(quote);
    });

    it('preserves snapshots of users with a shared identifier prefix', async () => {
      const first = 'timezone-prefix-user';
      const second = `${first}extra`;

      const firstKey = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: first
      });

      const secondKey = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: second
      });

      await cache.set(firstKey, 'first', 60000);
      await cache.set(secondKey, 'second', 60000);

      await cache.removePortfolioSnapshotsByUserId({
        userId: first
      });

      expect(await cache.get(firstKey)).toBeUndefined();
      expect(await cache.get(secondKey)).toBe('second');
    });
  }
);
