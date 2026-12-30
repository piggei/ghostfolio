import { createPortfolioResponseFxCapture } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { PortfolioSnapshotProcessor } from './portfolio-snapshot.processor';

jest.mock(
  '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator.factory',
  () => ({ PortfolioCalculatorFactory: jest.fn() })
);
jest.mock(
  '@ghostfolio/api/services/account-balance/account-balance.service',
  () => ({ AccountBalanceService: jest.fn() })
);
jest.mock('@ghostfolio/api/services/activities/activities.service', () => ({
  ActivitiesService: jest.fn()
}));
jest.mock(
  '@ghostfolio/api/services/configuration/configuration.service',
  () => ({ ConfigurationService: jest.fn() })
);
jest.mock('@ghostfolio/api/services/redis-cache/redis-cache.service', () => ({
  RedisCacheService: jest.fn()
}));
jest.mock(
  '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service',
  () => ({
    ExchangeRateDataService: jest.fn()
  })
);

describe('Portfolio snapshot cache producer', () => {
  it('computes once without reading an older cache and writes the matching FX context', async () => {
    const snapshot = { historicalData: [] };
    const calculationContext = {
      version: 1,
      currency: 'EUR',
      exchangeRatesByCurrency: { USDEUR: { '2026-01-01': 0.8 } }
    };
    const calculator = {
      getSnapshot: jest.fn().mockResolvedValue(snapshot),
      getCalculationContext: jest.fn().mockReturnValue(calculationContext),
      computeSnapshot: jest.fn()
    };
    const factory = { createCalculator: jest.fn().mockReturnValue(calculator) };
    const redis = {
      getCurrentPortfolioSnapshotKey: jest.fn().mockReturnValue('snapshot-key'),
      set: jest.fn().mockResolvedValue(undefined)
    };
    const activities = {
      getActivitiesForPortfolioCalculator: jest
        .fn()
        .mockResolvedValue({ activities: [] })
    };
    const balances = {
      getAccountBalanceItems: jest.fn().mockResolvedValue([])
    };
    const processor = new PortfolioSnapshotProcessor(
      balances as never,
      activities as never,
      factory as never,
      { get: () => 60000 } as never,
      redis as never
    );
    const result = await processor.calculatePortfolioSnapshot({
      id: 'snapshot-key',
      data: {
        userId: 'test',
        userCurrency: 'EUR',
        calculationType: PerformanceCalculationType.ROI,
        filters: []
      }
    } as never);
    expect(result).toBe(snapshot);
    expect(factory.createCalculator).toHaveBeenCalledWith(
      expect.objectContaining({ usePortfolioSnapshotCache: false })
    );
    expect(calculator.getSnapshot).toHaveBeenCalledTimes(1);
    expect(calculator.computeSnapshot).not.toHaveBeenCalled();
    expect(redis.set).toHaveBeenCalledTimes(1);
    const [key, serialized] = redis.set.mock.calls[0];
    expect(key).toBe('snapshot-key');
    expect(JSON.parse(serialized)).toEqual({
      calculationContext,
      portfolioSnapshot: snapshot,
      expiration: expect.any(Number)
    });
  });

  it('does not publish a partial context when the calculation fails', async () => {
    const calculator = {
      getSnapshot: jest.fn().mockRejectedValue(new Error('calculation failed')),
      getCalculationContext: jest.fn()
    };
    const redis = {
      getCurrentPortfolioSnapshotKey: jest
        .fn()
        .mockResolvedValue('snapshot-key'),
      set: jest.fn()
    };
    const processor = new PortfolioSnapshotProcessor(
      { getAccountBalanceItems: async () => [] } as never,
      {
        getActivitiesForPortfolioCalculator: async () => ({ activities: [] })
      } as never,
      { createCalculator: () => calculator } as never,
      { get: () => 60000 } as never,
      redis as never
    );
    await expect(
      processor.calculatePortfolioSnapshot({
        id: 'snapshot-key',
        data: {
          userId: 'test',
          userCurrency: 'EUR',
          calculationType: PerformanceCalculationType.ROI
        }
      } as never)
    ).rejects.toThrow('calculation failed');
    expect(calculator.getCalculationContext).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });
});

describe('NG snapshot FX synchronization boundary', () => {
  const job = {
    id: 'snapshot-key',
    data: {
      userId: 'test',
      userCurrency: 'EUR',
      calculationType: PerformanceCalculationType.ROI,
      filters: []
    }
  } as never;
  function fixture() {
    let contextActive = false;
    const activities = {
      getActivitiesForPortfolioCalculator: jest.fn(async () => {
        expect(contextActive).toBe(true);
        return { activities: [] };
      })
    };
    const balances = {
      getAccountBalanceItems: jest.fn(async () => {
        expect(contextActive).toBe(true);
        return [];
      })
    };
    const calculator = {
      getSnapshot: jest.fn(async () => {
        expect(contextActive).toBe(true);
        return { historicalData: [] };
      }),
      getCalculationContext: jest.fn()
    };
    const redis = {
      getCurrentPortfolioSnapshotKey: jest
        .fn()
        .mockResolvedValue('snapshot-key'),
      set: jest.fn()
    };
    const fx = {
      withSynchronizedSnapshotRates: jest.fn(async (_scope, operation) => {
        contextActive = true;
        try {
          return await operation();
        } finally {
          contextActive = false;
        }
      }),
      withCapturedPortfolioResponseRates: jest.fn(
        async (_scope, _capture, operation) => {
          contextActive = true;
          try {
            return await operation();
          } finally {
            contextActive = false;
          }
        }
      ),
      isPortfolioResponseFxCurrent: jest.fn().mockResolvedValue(true)
    };
    const processor = new PortfolioSnapshotProcessor(
      balances as never,
      activities as never,
      { createCalculator: () => calculator } as never,
      {
        get: (name: string) => (name === 'GHOSTFOLIO_NG' ? true : 60000)
      } as never,
      redis as never,
      fx as never
    );
    return { processor, redis, fx, activities, balances, calculator };
  }

  it('holds the FX context across all financial input reads and snapshot calculation', async () => {
    const { processor, redis, fx, activities, balances } = fixture();
    await processor.calculatePortfolioSnapshot(job);
    expect(fx.withSynchronizedSnapshotRates).toHaveBeenCalledWith(
      { userId: 'test', userCurrency: 'EUR', ttlMs: 60000 },
      expect.any(Function)
    );
    expect(
      activities.getActivitiesForPortfolioCalculator
    ).toHaveBeenCalledTimes(1);
    expect(balances.getAccountBalanceItems).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it('does not start financial input reads or publish if FX loading detects a superseded revision', async () => {
    const { processor, redis, fx, activities } = fixture();
    fx.withSynchronizedSnapshotRates.mockResolvedValueOnce(undefined);
    await expect(
      processor.calculatePortfolioSnapshot(job)
    ).resolves.toBeUndefined();
    expect(
      activities.getActivitiesForPortfolioCalculator
    ).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('discards the job if the durable snapshot key changes during FX loading or computation', async () => {
    const first = fixture();
    first.redis.getCurrentPortfolioSnapshotKey
      .mockResolvedValueOnce('snapshot-key')
      .mockResolvedValueOnce('new-key');
    await expect(
      first.processor.calculatePortfolioSnapshot(job)
    ).resolves.toBeUndefined();
    expect(
      first.activities.getActivitiesForPortfolioCalculator
    ).not.toHaveBeenCalled();
    expect(first.redis.set).not.toHaveBeenCalled();
    const second = fixture();
    second.redis.getCurrentPortfolioSnapshotKey
      .mockResolvedValueOnce('snapshot-key')
      .mockResolvedValueOnce('snapshot-key')
      .mockResolvedValueOnce('new-key');
    await expect(
      second.processor.calculatePortfolioSnapshot(job)
    ).resolves.toBeUndefined();
    expect(second.calculator.getSnapshot).toHaveBeenCalledTimes(1);
    expect(second.redis.set).not.toHaveBeenCalled();
  });

  const capturedJob = () => {
    const fxContext = createPortfolioResponseFxCapture({
      dependencyKey: 'fixture',
      userId: 'test',
      userCurrency: 'EUR',
      derivedCurrencyFactors: {},
      exchangeRates: { USDEUR: 0.5, EURUSD: 2 }
    });
    return {
      fxContext,
      job: {
        id: 'snapshot-key',
        data: {
          userId: 'test',
          userCurrency: 'EUR',
          calculationType: PerformanceCalculationType.ROI,
          filters: [],
          fxContext
        }
      } as never
    };
  };

  it('uses a supplied capture for all worker reads and publishes under its exact identity', async () => {
    const { processor, redis, fx, activities, balances } = fixture();
    const { fxContext, job: captured } = capturedJob();
    await processor.calculatePortfolioSnapshot(captured);
    expect(fx.withSynchronizedSnapshotRates).not.toHaveBeenCalled();
    expect(fx.withCapturedPortfolioResponseRates).toHaveBeenCalledWith(
      { userId: 'test', userCurrency: 'EUR' },
      fxContext,
      expect.any(Function)
    );
    expect(
      activities.getActivitiesForPortfolioCalculator
    ).toHaveBeenCalledTimes(1);
    expect(balances.getAccountBalanceItems).toHaveBeenCalledTimes(1);
    expect(fx.isPortfolioResponseFxCurrent).toHaveBeenCalledTimes(1);
    expect(redis.getCurrentPortfolioSnapshotKey).toHaveBeenCalledTimes(3);
    for (const [scope] of redis.getCurrentPortfolioSnapshotKey.mock.calls) {
      expect(scope).toEqual(
        expect.objectContaining({ fxContextId: fxContext.id })
      );
    }
    expect(redis.set).toHaveBeenCalledTimes(1);
    expect(JSON.parse(redis.set.mock.calls[0][1])).toEqual(
      expect.objectContaining({ fxContextId: fxContext.id })
    );
  });

  it('does not start or publish an explicitly captured job after an FX revision change', async () => {
    const { job: captured } = capturedJob();
    const first = fixture();
    first.fx.withCapturedPortfolioResponseRates.mockResolvedValueOnce(
      undefined
    );
    await first.processor.calculatePortfolioSnapshot(captured);
    expect(
      first.activities.getActivitiesForPortfolioCalculator
    ).not.toHaveBeenCalled();
    expect(first.redis.set).not.toHaveBeenCalled();
    const second = fixture();
    second.fx.isPortfolioResponseFxCurrent.mockResolvedValueOnce(false);
    await second.processor.calculatePortfolioSnapshot(captured);
    expect(second.calculator.getSnapshot).toHaveBeenCalledTimes(1);
    expect(second.redis.set).not.toHaveBeenCalled();
  });
});
