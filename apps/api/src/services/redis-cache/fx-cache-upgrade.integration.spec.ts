import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Test, TestingModule } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';
import { RedisCacheModule } from './redis-cache.module';
import { RedisCacheService } from './redis-cache.service';

const enabled = process.env.REDIS_INTEGRATION_TEST === '1';

(enabled ? describe : describe.skip)(
  'FX policy upgrade with real Redis',
  () => {
    let module: TestingModule;
    let cache: RedisCacheService;
    const revision = 'fx-upgrade-fixed-revision';
    const hash = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    const keys = new Set<string>();
    const remember = (key: string) => {
      keys.add(key);
      return key;
    };

    beforeAll(async () => {
      if (
        process.env.REDIS_HOST !== '127.0.0.1' ||
        process.env.REDIS_PORT !== '6380' ||
        process.env.REDIS_DB !== '0' ||
        process.env.GHOSTFOLIO_NG !== 'true' ||
        process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION !== 'true'
      ) {
        throw new Error('Isolated NG Redis configuration required');
      }
      module = await Test.createTestingModule({ imports: [RedisCacheModule] })
        .overrideProvider(PortfolioSnapshotRevisionService)
        .useValue({ getRevision: jest.fn().mockResolvedValue(revision) })
        .compile();
      await module.init();
      cache = module.get(RedisCacheService);
      expect(await cache.isHealthy()).toBe(true);
    });

    afterEach(async () => {
      for (const key of keys) await cache.remove(key);
      keys.clear();
    });
    afterAll(async () => {
      await module?.close();
    });

    async function setup() {
      const userId = `fx-policy-upgrade-${randomUUID()}`;
      const input = {
        userId,
        userCurrency: 'USD',
        calculationType: PerformanceCalculationType.MWR
      };
      const generation = randomUUID();
      const epoch = remember(`portfolio-valuation-epoch-v3-${hash(userId)}`);
      await cache.set(epoch, generation, 60000);
      const prefix = `portfolio-valuation-v3-${hash(userId)}-${generation}-`;
      const scope = [
        input.calculationType,
        [],
        input.userCurrency,
        false,
        revision
      ];
      const old = remember(
        prefix +
          hash(
            JSON.stringify([
              ...scope,
              ['ng-fx-certification-v1'],
              ['manual-quote-revision-v1']
            ])
          )
      );
      const expected = remember(
        prefix +
          hash(
            JSON.stringify([
              ...scope,
              ['ng-fx-certification-v1', 'ng-historical-fx-causal-v2'],
              ['manual-quote-revision-v1']
            ])
          )
      );
      const current = remember(
        await cache.getCurrentPortfolioSnapshotKey(input)
      );
      expect(current).toBe(expected);
      expect(current).not.toBe(old);
      return { input, old, current, epoch, generation };
    }

    it('misses an obsolete populated snapshot and reuses the new identity without rotating the generation', async () => {
      const { input, old, current, epoch, generation } = await setup();
      await cache.set(old, 'obsolete-valuation', 60000);
      expect(
        await cache.get(await cache.getCurrentPortfolioSnapshotKey(input))
      ).toBeUndefined();
      await cache.set(current, 'causal-valuation', 60000);
      expect(
        await cache.get(await cache.getCurrentPortfolioSnapshotKey(input))
      ).toBe('causal-valuation');
      await cache.set(old, 'late-old-worker', 60000);
      expect(await cache.get(current)).toBe('causal-valuation');
      expect(await cache.get(old)).toBe('late-old-worker');
      expect(await cache.get(epoch)).toBe(generation);
    });

    it('allows obsolete keys to expire without removing the new snapshot', async () => {
      const { old, current } = await setup();
      await cache.set(old, 'obsolete', 300);
      await cache.set(current, 'current', 60000);
      const deadline = Date.now() + 5000;
      while ((await cache.get(old)) !== undefined && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(await cache.get(old)).toBeUndefined();
      expect(await cache.get(current)).toBe('current');
    }, 10000);
  }
);
