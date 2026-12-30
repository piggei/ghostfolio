import { PortfolioCalculatorFactory } from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator.factory';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { PortfolioSnapshotProcessor } from './portfolio-snapshot.processor';

describe('Cash snapshot cache isolation', () => {
  const userId = 'cash-cache-test';
  let values: Map<string, string>;
  let cache: RedisCacheService;
  let writeGeneration: jest.Mock;
  beforeEach(() => {
    values = new Map();
    writeGeneration = jest.fn(async (key: string, value: string) => {
      values.set(key, value);
      return true;
    });
    const store = {
      on: jest.fn(),
      set: writeGeneration,
      async *iterator() {
        yield* values.entries();
      }
    };
    cache = new RedisCacheService(
      {
        stores: [store],
        get: async (key: string) => values.get(key),
        set: async (key: string, value: string) => {
          values.set(key, value);
        },
        clear: async () => values.clear(),
        del: async (key: string) => values.delete(key),
        mdel: async (keys: string[]) => {
          for (const key of keys) values.delete(key);
        }
      } as never,
      { get: () => 60000 } as never
    );
  });
  const scope = () => ({
    userId,
    calculationType: PerformanceCalculationType.ROAI,
    filters: []
  });
  it('preserves the official canonical key and isolates all-recorded cash', () => {
    const normal = cache.getPortfolioSnapshotKey(scope());
    expect(
      cache.getPortfolioSnapshotKey({ ...scope(), withHiddenCash: false })
    ).toBe(normal);
    expect(
      cache.getPortfolioSnapshotKey({ ...scope(), withHiddenCash: true })
    ).toBe(normal + '-cash-all');
  });
  it('isolates versioned snapshots from legacy valuations', async () => {
    const legacy = `portfolio-snapshot-${userId}-ROAI`;
    const current = cache.getPortfolioSnapshotKey(scope());

    expect(current).toBe(`portfolio-snapshot-${userId}-v2-ROAI`);
    expect(current).not.toBe(legacy);

    values.set(legacy, 'legacy-valuation');

    expect(await cache.get(current)).toBeUndefined();

    values.set(current, 'corrected-valuation');

    expect(await cache.get(current)).toBe('corrected-valuation');
    expect(await cache.get(legacy)).toBe('legacy-valuation');
  });

  it('isolates different account filters within the current version', () => {
    const first = cache.getPortfolioSnapshotKey({
      ...scope(),
      filters: [{ type: 'ACCOUNT', id: 'account-one' }]
    });

    const second = cache.getPortfolioSnapshotKey({
      ...scope(),
      filters: [{ type: 'ACCOUNT', id: 'account-two' }]
    });

    expect(first).not.toBe(second);
    expect(first).not.toBe(cache.getPortfolioSnapshotKey(scope()));
    expect(first).toContain('-v2-');
    expect(second).toContain('-v2-');
  });

  it('isolates all four financial calculation methods', () => {
    const keys = [
      PerformanceCalculationType.ROAI,
      PerformanceCalculationType.ROI,
      PerformanceCalculationType.TWR,
      PerformanceCalculationType.MWR
    ].map((calculationType) =>
      cache.getPortfolioSnapshotKey({
        ...scope(),
        calculationType
      })
    );

    expect(new Set(keys).size).toBe(4);
    expect(keys.every((key) => key.includes('-v2-'))).toBe(true);
  });

  it('invalidates legacy and current snapshots without clearing other caches', async () => {
    const legacy = `portfolio-snapshot-${userId}-ROAI`;
    const current = cache.getPortfolioSnapshotKey(scope());
    const allCash = cache.getPortfolioSnapshotKey({
      ...scope(),
      withHiddenCash: true
    });

    const otherUser = cache.getPortfolioSnapshotKey({
      ...scope(),
      userId: 'another-user'
    });

    values.set(legacy, 'legacy');
    values.set(current, 'current');
    values.set(allCash, 'all-cash');
    values.set(otherUser, 'other-user');
    values.set('quote-YAHOO-AAPL', 'quote');

    await cache.removePortfolioSnapshotsByUserId({ userId });

    expect(values.has(legacy)).toBe(false);
    expect(values.has(current)).toBe(false);
    expect(values.has(allCash)).toBe(false);

    expect(values.get(otherUser)).toBe('other-user');
    expect(values.get('quote-YAHOO-AAPL')).toBe('quote');
    expect(values.size).toBe(3);
  });

  it('preserves snapshots of users with a shared identifier prefix', async () => {
    const otherUserId = `${userId}extra`;

    const current = cache.getPortfolioSnapshotKey(scope());
    const legacy = `portfolio-snapshot-${userId}-ROAI`;

    const otherCurrent = cache.getPortfolioSnapshotKey({
      ...scope(),
      userId: otherUserId
    });

    const otherLegacy = `portfolio-snapshot-${otherUserId}-ROAI`;

    for (const key of [current, legacy, otherCurrent, otherLegacy]) {
      values.set(key, key);
    }

    await cache.removePortfolioSnapshotsByUserId({ userId });

    expect(values.has(current)).toBe(false);
    expect(values.has(legacy)).toBe(false);

    expect(values.get(otherCurrent)).toBe(otherCurrent);
    expect(values.get(otherLegacy)).toBe(otherLegacy);
    expect(values.size).toBe(3);
  });

  it('invalidates both views only for the changed user', async () => {
    const normal = cache.getPortfolioSnapshotKey(scope()),
      all = cache.getPortfolioSnapshotKey({ ...scope(), withHiddenCash: true });
    values.set(normal, 'one');
    values.set(all, 'two');
    values.set(
      cache.getPortfolioSnapshotKey({ ...scope(), userId: 'another-user' }),
      'other'
    );
    await cache.removePortfolioSnapshotsByUserId({ userId });
    expect(values.has(normal)).toBe(false);
    expect(values.has(all)).toBe(false);
    expect(values.size).toBe(2);
  });
  it.each([undefined, true])(
    'passes cash selection to both processor inputs and cache key (%s)',
    async (withHiddenCash) => {
      const balances = {
        getAccountBalanceItems: jest.fn().mockResolvedValue([])
      };
      const activities = {
        getActivitiesForPortfolioCalculator: jest
          .fn()
          .mockResolvedValue({ activities: [] })
      };
      const factory = {
        createCalculator: jest.fn().mockReturnValue({
          getSnapshot: jest.fn().mockResolvedValue({ positions: [] }),
          getCalculationContext: jest.fn().mockReturnValue({
            version: 1,
            currency: 'EUR',
            exchangeRatesByCurrency: {}
          })
        })
      };
      const processor = new PortfolioSnapshotProcessor(
        balances as never,
        activities as never,
        factory as never,
        { get: () => 10000 } as never,
        cache
      );
      const data = { ...scope(), userCurrency: 'EUR', withHiddenCash };
      const id = await cache.getCurrentPortfolioSnapshotKey(data);
      await processor.calculatePortfolioSnapshot({ id, data } as never);
      expect(balances.getAccountBalanceItems).toHaveBeenCalledWith(
        expect.objectContaining({ withHiddenCash })
      );
      expect(
        activities.getActivitiesForPortfolioCalculator
      ).toHaveBeenCalledWith(
        expect.objectContaining({ withHiddenCash, withCash: true })
      );
      expect(factory.createCalculator).toHaveBeenCalledWith(
        expect.objectContaining({ withHiddenCash })
      );
      expect(values.has(id)).toBe(true);
    }
  );
  it('coalesces cold generations and isolates every current cache scope', async () => {
    const data = { ...scope(), userCurrency: 'EUR' };
    const keys = await Promise.all(
      Array.from({ length: 8 }, () =>
        cache.getCurrentPortfolioSnapshotKey(data)
      )
    );
    expect(new Set(keys).size).toBe(1);
    expect(writeGeneration).toHaveBeenCalledTimes(1);

    const otherKeys = await Promise.all([
      cache.getCurrentPortfolioSnapshotKey({ ...data, userCurrency: 'USD' }),
      cache.getCurrentPortfolioSnapshotKey({ ...data, userId: 'other-user' }),
      cache.getCurrentPortfolioSnapshotKey({ ...data, withHiddenCash: true }),
      cache.getCurrentPortfolioSnapshotKey({
        ...data,
        calculationType: PerformanceCalculationType.MWR
      }),
      cache.getCurrentPortfolioSnapshotKey({
        ...data,
        filters: [{ type: 'ACCOUNT', id: 'account-a' }]
      }),
      cache.getCurrentPortfolioSnapshotKey({
        ...data,
        filters: [{ type: 'ACCOUNT', id: 'account-b' }]
      })
    ]);
    expect(new Set([keys[0], ...otherKeys]).size).toBe(7);
    expect(
      await cache.getCurrentPortfolioSnapshotKey({
        ...data,
        withHiddenCash: false
      })
    ).toBe(keys[0]);
  });

  it('never reuses a generation after invalidation or a global cache reset', async () => {
    const data = { ...scope(), userCurrency: 'EUR' };
    const initial = await cache.getCurrentPortfolioSnapshotKey(data);
    const other = await cache.getCurrentPortfolioSnapshotKey({
      ...data,
      userId: 'other-user'
    });
    await cache.set(other, 'other');
    await Promise.all([
      cache.removePortfolioSnapshotsByUserId({ userId }),
      cache.removePortfolioSnapshotsByUserId({ userId })
    ]);
    const changed = await cache.getCurrentPortfolioSnapshotKey(data);
    expect(changed).not.toBe(initial);
    await cache.set(initial, 'late');
    expect(await cache.get(changed)).toBeUndefined();
    expect(await cache.get(other)).toBe('other');
    expect(
      await cache.getCurrentPortfolioSnapshotKey({
        ...data,
        userId: 'other-user'
      })
    ).toBe(other);

    await cache.reset();
    await cache.set(changed, 'late after reset');
    const afterReset = await cache.getCurrentPortfolioSnapshotKey(data);
    expect(new Set([initial, changed, afterReset]).size).toBe(3);
    expect(await cache.get(afterReset)).toBeUndefined();
  });

  it('propagates rejected generation writes and permits retry', async () => {
    writeGeneration.mockResolvedValue(false);
    const data = { ...scope(), userCurrency: 'EUR' };
    await expect(cache.getCurrentPortfolioSnapshotKey(data)).rejects.toThrow(
      'Portfolio snapshot generation could not be written'
    );
    await expect(
      cache.removePortfolioSnapshotsByUserId({ userId })
    ).rejects.toThrow('Portfolio snapshot generation could not be written');
    writeGeneration.mockImplementation(async (key: string, value: string) => {
      values.set(key, value);
      return true;
    });
    expect(await cache.getCurrentPortfolioSnapshotKey(data)).toContain(
      'portfolio-valuation-v3-'
    );
  });

  it('discards a running superseded job and preserves a newer publication', async () => {
    const data = { ...scope(), userCurrency: 'EUR' };
    const oldKey = await cache.getCurrentPortfolioSnapshotKey(data);
    let started!: () => void;
    let finish!: (value: unknown) => void;
    const calculating = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const freshSnapshot = { historicalData: [{ netWorth: 200 }] };
    const calculator = {
      getSnapshot: jest
        .fn()
        .mockImplementationOnce(() => {
          started();
          return pending;
        })
        .mockResolvedValue(freshSnapshot),
      getCalculationContext: jest.fn().mockReturnValue({
        version: 1,
        currency: 'EUR',
        exchangeRatesByCurrency: {}
      })
    };
    const activities = {
      getActivitiesForPortfolioCalculator: jest
        .fn()
        .mockResolvedValue({ activities: [] })
    };
    const processor = new PortfolioSnapshotProcessor(
      { getAccountBalanceItems: async () => [] } as never,
      activities as never,
      { createCalculator: () => calculator } as never,
      { get: () => 60000 } as never,
      cache
    );
    const oldJob = processor.calculatePortfolioSnapshot({
      id: oldKey,
      data
    } as never);
    await calculating;
    await cache.removePortfolioSnapshotsByUserId({ userId });
    const newKey = await cache.getCurrentPortfolioSnapshotKey(data);
    expect(newKey).not.toBe(oldKey);
    await expect(
      processor.calculatePortfolioSnapshot({ id: newKey, data } as never)
    ).resolves.toEqual(freshSnapshot);
    finish({ historicalData: [{ netWorth: 100 }] });
    await expect(oldJob).resolves.toBeUndefined();
    expect(await cache.get(oldKey)).toBeUndefined();
    expect(JSON.parse((await cache.get(newKey))!)).toMatchObject({
      portfolioSnapshot: freshSnapshot
    });

    // Queued jobs from an earlier generation or application version cannot
    // begin a new acquisition on behalf of the current generation.
    await expect(
      processor.calculatePortfolioSnapshot({ id: oldKey, data } as never)
    ).resolves.toBeUndefined();
    await expect(
      processor.calculatePortfolioSnapshot({
        id: cache.getPortfolioSnapshotKey(data),
        data
      } as never)
    ).resolves.toBeUndefined();
    expect(
      activities.getActivitiesForPortfolioCalculator
    ).toHaveBeenCalledTimes(2);
  });

  it('keeps a write racing the final generation check outside the current namespace', async () => {
    const data = { ...scope(), userCurrency: 'EUR' };
    const oldKey = await cache.getCurrentPortfolioSnapshotKey(data);
    const originalSet = cache.set.bind(cache);
    const set = jest
      .spyOn(cache, 'set')
      .mockImplementationOnce(async (key, value, ttl) => {
        await cache.removePortfolioSnapshotsByUserId({ userId });
        return originalSet(key, value, ttl);
      });
    const processor = new PortfolioSnapshotProcessor(
      { getAccountBalanceItems: async () => [] } as never,
      {
        getActivitiesForPortfolioCalculator: async () => ({ activities: [] })
      } as never,
      {
        createCalculator: () => ({
          getSnapshot: async () => ({ historicalData: [] }),
          getCalculationContext: () => ({
            version: 1,
            currency: 'EUR',
            exchangeRatesByCurrency: {}
          })
        })
      } as never,
      { get: () => 60000 } as never,
      cache
    );
    try {
      await processor.calculatePortfolioSnapshot({ id: oldKey, data } as never);
      const current = await cache.getCurrentPortfolioSnapshotKey(data);
      expect(current).not.toBe(oldKey);
      expect(await cache.get(oldKey)).toBeDefined();
      expect(await cache.get(current)).toBeUndefined();
      expect(set).toHaveBeenCalledWith(oldKey, expect.any(String), 86400000);
    } finally {
      set.mockRestore();
    }
  });

  it('retries a cache hit invalidated during its read instead of returning the old snapshot', async () => {
    const data = { ...scope(), userCurrency: 'EUR' };
    const oldKey = await cache.getCurrentPortfolioSnapshotKey(data);
    const payload = (netWorth: number) =>
      JSON.stringify({
        expiration: Date.now() + 60000,
        portfolioSnapshot: { historicalData: [{ netWorth }] }
      });
    await cache.set(oldKey, payload(100));
    const originalGet = cache.get.bind(cache);
    const get = jest.spyOn(cache, 'get').mockImplementation(async (key) => {
      const value = await originalGet(key);
      if (key === oldKey) {
        await cache.removePortfolioSnapshotsByUserId({ userId });
        const current = await cache.getCurrentPortfolioSnapshotKey(data);
        await cache.set(current, payload(200));
      }
      return value;
    });
    const queue = { addJobToQueue: jest.fn() };
    const factory = new PortfolioCalculatorFactory(
      { get: jest.fn() } as never,
      {} as never,
      {} as never,
      queue as never,
      cache
    );
    try {
      const calculator = factory.createCalculator({
        ...scope(),
        activities: [],
        currency: 'EUR'
      });
      expect((await calculator.getSnapshot()).historicalData[0].netWorth).toBe(
        200
      );
      expect(queue.addJobToQueue).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });

  it('serves repeated real calculator cache hits without quotes or recomputation', async () => {
    for (const [withHiddenCash, netWorth] of [
      [false, 11],
      [true, 22]
    ] as const) {
      values.set(
        await cache.getCurrentPortfolioSnapshotKey({
          ...scope(),
          userCurrency: 'EUR',
          withHiddenCash
        }),
        JSON.stringify({
          expiration: Date.now() + 60000,
          portfolioSnapshot: { historicalData: [{ netWorth }] }
        })
      );
    }
    const quotes = { getValues: jest.fn() },
      queue = { addJobToQueue: jest.fn() };
    const factory = new PortfolioCalculatorFactory(
      { get: jest.fn() } as never,
      quotes as never,
      {} as never,
      queue as never,
      cache
    );
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      const all = i % 2 === 1;
      const calculator = factory.createCalculator({
        ...scope(),
        activities: [],
        currency: 'EUR',
        withHiddenCash: all
      });
      expect((await calculator.getSnapshot()).historicalData[0].netWorth).toBe(
        all ? 22 : 11
      );
    }
    console.log(
      'Cash cache microbenchmark: 100 in-memory warm reads, ms=' +
        Math.round(performance.now() - started)
    );
    expect(quotes.getValues).not.toHaveBeenCalled();
    expect(queue.addJobToQueue).not.toHaveBeenCalled();
  });
});
