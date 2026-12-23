import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { PortfolioChangedListener } from '@ghostfolio/api/events/portfolio-changed.listener';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Test, TestingModule } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import { RedisCacheModule } from './redis-cache.module';
import { RedisCacheService } from './redis-cache.service';

const enabled = process.env.REDIS_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'Portfolio snapshot cache with real Redis',
  () => {
    let module: TestingModule;
    let cache: RedisCacheService;

    const fixtureKeys = new Set<string>();

    const generationKeyForFixture = (id: string) =>
      `portfolio-valuation-epoch-v3-${createHash('sha256').update(id).digest('hex')}`;

    const setFixture = async (key: string, value: string, ttl: number) => {
      fixtureKeys.add(key);
      await cache.set(key, value, ttl);
    };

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
      try {
        if (cache) {
          const keys = [...fixtureKeys];
          const results = await Promise.allSettled(
            keys.map((key) => cache.remove(key))
          );

          const failures = results.filter(
            (result) => result.status === 'rejected'
          );

          if (failures.length > 0) {
            throw new Error(
              `Failed to remove ${failures.length} Redis fixtures`
            );
          }

          for (const key of keys) {
            expect(await cache.get(key)).toBeUndefined();
          }
        }
      } finally {
        await module?.close();
      }
    });

    it('removes changed-user snapshots before debounced refresh with real Redis', async () => {
      const changedUser = 'immediate-invalidation-test';
      fixtureKeys.add(generationKeyForFixture(changedUser));
      const otherUser = 'immediate-invalidation-other-user';
      const changedKey = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: changedUser
      });
      const otherKey = cache.getPortfolioSnapshotKey({
        ...scope,
        userId: otherUser
      });
      const user = jest.fn().mockResolvedValue(null);
      const remove = jest.spyOn(cache, 'removePortfolioSnapshotsByUserId');
      const listener = new PortfolioChangedListener(
        {} as never,
        {} as never,
        cache,
        { user } as never
      );
      try {
        await setFixture(changedKey, 'old-snapshot', 60000);
        await setFixture(otherKey, 'other-snapshot', 60000);
        listener.handlePortfolioChangedEvent(
          new PortfolioChangedEvent({ userId: changedUser })
        );
        expect(remove).toHaveBeenCalledWith({ userId: changedUser });
        await remove.mock.results[0].value;
        expect(await cache.get(changedKey)).toBeUndefined();
        expect(await cache.get(otherKey)).toBe('other-snapshot');
        expect(user).not.toHaveBeenCalled();
      } finally {
        remove.mockRestore();
        // Let this listener's real debounce timer finish before closing Redis.
        await new Promise((resolve) => setTimeout(resolve, 5100));
        await cache.remove(changedKey);
        await cache.remove(otherKey);
      }
      expect(user).toHaveBeenCalledWith({ id: changedUser });
    }, 15000);

    it('isolates current generations and late publications across real Redis', async () => {
      const data = {
        ...scope,
        userId: `generation-${randomUUID()}`,
        userCurrency: 'EUR'
      };
      const other = { ...data, userId: `${data.userId}-other` };
      const keys = new Set<string>();
      const keyFor = async (input: typeof data) => {
        const key = await cache.getCurrentPortfolioSnapshotKey(input);
        keys.add(key);
        return key;
      };
      const generationKey = (id: string) =>
        `portfolio-valuation-epoch-v3-${createHash('sha256').update(id).digest('hex')}`;
      try {
        const old = await keyFor(data);
        const otherKey = await keyFor(other);
        const usd = await keyFor({ ...data, userCurrency: 'USD' });
        expect(new Set([old, otherKey, usd]).size).toBe(3);
        await setFixture(old, 'old', 60000);
        await setFixture(otherKey, 'other', 60000);
        await setFixture(usd, 'old USD', 60000);
        await cache.removePortfolioSnapshotsByUserId({ userId: data.userId });
        const current = await keyFor(data);
        const currentUsd = await keyFor({ ...data, userCurrency: 'USD' });
        expect(current).not.toBe(old);
        expect(currentUsd).not.toBe(usd);
        expect(await cache.get(old)).toBeUndefined();
        expect(await cache.get(usd)).toBeUndefined();
        await setFixture(current, 'new', 60000);
        await setFixture(old, 'late result', 60000);
        expect(await cache.get(current)).toBe('new');
        expect(await cache.get(currentUsd)).toBeUndefined();
        expect(await keyFor(other)).toBe(otherKey);
        expect(await cache.get(otherKey)).toBe('other');
      } finally {
        for (const key of keys) {
          await cache.remove(key);
        }
        await cache.remove(generationKey(data.userId));
        await cache.remove(generationKey(other.userId));
      }
    });

    it('coalesces concurrent cold generation reads and does not expire generation metadata at the default TTL', async () => {
      const data = {
        ...scope,
        userId: `generation-${randomUUID()}`,
        userCurrency: 'EUR'
      };
      try {
        const keys = await Promise.all(
          Array.from({ length: 8 }, () =>
            cache.getCurrentPortfolioSnapshotKey(data)
          )
        );
        expect(new Set(keys).size).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await cache.getCurrentPortfolioSnapshotKey(data)).toBe(keys[0]);
      } finally {
        await cache.remove(
          `portfolio-valuation-epoch-v3-${createHash('sha256').update(data.userId).digest('hex')}`
        );
      }
    });

    it('isolates legacy and versioned snapshots', async () => {
      const legacy = `portfolio-snapshot-${userId}-ROAI`;
      const current = cache.getPortfolioSnapshotKey(scope);

      expect(current).toContain('-v2-');

      await setFixture(legacy, 'legacy', 60000);

      expect(await cache.get(current)).toBeUndefined();

      const payload = JSON.stringify({
        historicalData: [{ netWorth: 1000 }],
        exchangeRates: { EURUSD: null }
      });

      await setFixture(current, payload, 60000);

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
        await setFixture(key, String(index), 60000);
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

      await setFixture(key, 'temporary', 1000);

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
        await setFixture(key, key, 60000);
      }

      fixtureKeys.add(generationKeyForFixture(userId));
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

      await setFixture(firstKey, 'first', 60000);
      await setFixture(secondKey, 'second', 60000);

      fixtureKeys.add(generationKeyForFixture(first));
      await cache.removePortfolioSnapshotsByUserId({
        userId: first
      });

      expect(await cache.get(firstKey)).toBeUndefined();
      expect(await cache.get(secondKey)).toBe('second');
    });
  }
);
