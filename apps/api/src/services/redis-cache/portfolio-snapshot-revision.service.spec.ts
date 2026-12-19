import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';
import { RedisCacheService } from './redis-cache.service';

describe('Persistent portfolio snapshot revision', () => {
  const scope = {
    calculationType: PerformanceCalculationType.MWR,
    userCurrency: 'EUR',
    userId: 'revision-unit-user'
  };
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  let query: jest.Mock;
  let revision: PortfolioSnapshotRevisionService;
  let values: Map<string, string>;

  const makeCache = (enabled: boolean, source = revision, guarded = false) =>
    new RedisCacheService(
      {
        stores: [
          {
            on: jest.fn(),
            set: async (key: string, value: string) => {
              values.set(key, value);
              return true;
            }
          }
        ],
        get: async (key: string) => values.get(key)
      } as never,
      {
        get: (key: string) =>
          key === 'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
            ? guarded
            : key === 'GHOSTFOLIO_NG'
              ? enabled
              : 60000
      } as never,
      source
    );

  beforeEach(() => {
    query = jest.fn().mockResolvedValue([{ revision: hashA, hasGlobal: true }]);
    revision = new PortfolioSnapshotRevisionService({
      $queryRaw: query
    } as never);
    values = new Map();
  });

  it('changes the snapshot identity without a Redis generation rotation', async () => {
    const cache = makeCache(true);
    const initial = await cache.getCurrentPortfolioSnapshotKey(scope);
    expect(await cache.getCurrentPortfolioSnapshotKey(scope)).toBe(initial);
    query.mockResolvedValue([{ revision: hashB, hasGlobal: true }]);
    expect(await cache.getCurrentPortfolioSnapshotKey(scope)).not.toBe(initial);
    expect(values.size).toBe(1);
  });

  it('separates request FX identities from each other and the existing durable namespace', async () => {
    const cache = makeCache(true);
    const legacy = await cache.getCurrentPortfolioSnapshotKey(scope);
    const firstScope = { ...scope, fxContextId: 'a'.repeat(64) };
    const secondScope = { ...scope, fxContextId: 'b'.repeat(64) };
    const first = await cache.getCurrentPortfolioSnapshotKey(firstScope);
    const second = await cache.getCurrentPortfolioSnapshotKey(secondScope);
    expect(new Set([legacy, first, second]).size).toBe(3);
    expect(await cache.getCurrentPortfolioSnapshotKey(firstScope)).toBe(first);
    expect(await cache.getCurrentPortfolioSnapshotKey(scope)).toBe(legacy);
    query.mockResolvedValue([{ revision: hashB, hasGlobal: true }]);
    expect(await cache.getCurrentPortfolioSnapshotKey(firstScope)).not.toBe(
      first
    );
  });

  it('fails closed when the persistent revision cannot be read', async () => {
    const cache = makeCache(true);
    await cache.getCurrentPortfolioSnapshotKey(scope);
    query.mockRejectedValue(new Error('database unavailable'));
    await expect(cache.getCurrentPortfolioSnapshotKey(scope)).rejects.toThrow(
      'database unavailable'
    );
  });

  it('rejects missing global metadata rather than falling back to an old namespace', async () => {
    query.mockResolvedValue([{ revision: hashA, hasGlobal: false }]);
    await expect(
      makeCache(true).getCurrentPortfolioSnapshotKey(scope)
    ).rejects.toThrow('Persistent portfolio snapshot revision unavailable');
  });

  it('coalesces overlapping maintenance and releases its guard after failure', async () => {
    let reject!: (error: Error) => void;
    query.mockReturnValueOnce(
      new Promise((_, rejectPromise) => {
        reject = rejectPromise;
      })
    );
    const pending = revision.compactSharedScopes();
    await revision.compactSharedScopes();
    expect(query).toHaveBeenCalledTimes(1);
    reject(new Error('maintenance unavailable'));
    await expect(pending).rejects.toThrow('maintenance unavailable');

    query.mockResolvedValueOnce([
      { scope: 'asset:test' },
      { scope: 'market:test' }
    ]);
    query.mockResolvedValueOnce([{ compacted: true }]);
    query.mockResolvedValueOnce([{ compacted: true }]);
    await revision.compactSharedScopes();
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[2][1]).toBe('asset:test');
    expect(query.mock.calls[3][1]).toBe('market:test');
  });

  it('rejects pending split snapshots and uses a separate guarded namespace', async () => {
    query.mockResolvedValue([
      { revision: hashA, hasGlobal: true, hasPendingSplit: false }
    ]);
    const unguarded =
      await makeCache(true).getCurrentPortfolioSnapshotKey(scope);
    const cache = makeCache(true, revision, true);
    const before = await cache.getCurrentPortfolioSnapshotKey(scope);
    expect(before).not.toBe(unguarded);
    query.mockResolvedValue([
      { revision: hashA, hasGlobal: true, hasPendingSplit: true }
    ]);
    await expect(cache.getCurrentPortfolioSnapshotKey(scope)).rejects.toThrow(
      'Portfolio split adjustment pending'
    );
    query.mockResolvedValue([
      { revision: hashB, hasGlobal: true, hasPendingSplit: false }
    ]);
    expect(await cache.getCurrentPortfolioSnapshotKey(scope)).not.toBe(before);
  });

  it('preserves the B02 namespace for non-NG mode', async () => {
    const cache = makeCache(false);
    const initial = await cache.getCurrentPortfolioSnapshotKey(scope);
    query.mockRejectedValue(new Error('must not read database'));
    expect(await cache.getCurrentPortfolioSnapshotKey(scope)).toBe(initial);
    expect(query).not.toHaveBeenCalled();
  });
});
