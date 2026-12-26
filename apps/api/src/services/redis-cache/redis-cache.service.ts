import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { NG_HISTORICAL_FX_POLICY_VERSION } from '@ghostfolio/api/services/exchange-rate-data/historical-fx-policy';
import { CACHE_TTL_INFINITE } from '@ghostfolio/common/config';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import { AssetProfileIdentifier, Filter } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { CACHE_MANAGER, Cache } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import ms from 'ms';
import { createHash, randomUUID } from 'node:crypto';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';

// Increment when persisted portfolio valuation semantics change.
const PORTFOLIO_SNAPSHOT_CACHE_VERSION = 'v2';

@Injectable()
export class RedisCacheService {
  private readonly logger = new Logger(RedisCacheService.name);

  private client: Cache['stores'][0];

  // Coalesce cold generation initialization within this API instance.
  private readonly pendingGenerations = new Map<string, Promise<string>>();

  public constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly configurationService: ConfigurationService,
    private readonly portfolioSnapshotRevisionService?: PortfolioSnapshotRevisionService
  ) {
    this.client = cache.stores[0];

    this.client.deserialize = (value) => {
      try {
        return JSON.parse(value);
      } catch {}

      return value;
    };

    this.client.on('error', (error) => {
      this.logger.error(error);
    });
  }

  public async get(key: string): Promise<string | undefined> {
    return this.cache.get(key);
  }

  public async getKeys(aPrefix?: string | string[]): Promise<string[]> {
    const keys: string[] = [];
    const prefixes = typeof aPrefix === 'string' ? [aPrefix] : aPrefix;

    try {
      if (this.client.iterator) {
        for await (const [key] of this.client.iterator({})) {
          if (!prefixes || prefixes.some((prefix) => key.startsWith(prefix))) {
            keys.push(key);
          }
        }
      }
    } catch {}

    return keys;
  }

  /**
   * Runtime cache and Bull job identity. A worker retains this exact key for
   * its entire calculation; invalidation changes the namespace, not just its
   * contents. Older keys cannot become current after an eviction or reset.
   */
  public async getCurrentPortfolioSnapshotKey({
    calculationType,
    filters,
    fxContextId,
    userCurrency,
    userId,
    withHiddenCash = false
  }: {
    calculationType: PerformanceCalculationType;
    filters?: Filter[];
    fxContextId?: string;
    userCurrency: string;
    userId: string;
    withHiddenCash?: boolean;
  }): Promise<string> {
    const generation = await this.getPortfolioSnapshotGeneration({ userId });
    const durableRevision =
      this.configurationService.get('GHOSTFOLIO_NG') === true
        ? await this.getPersistentPortfolioSnapshotRevision(
            userId,
            userCurrency
          )
        : undefined;
    const scopeHash = createHash('sha256')
      .update(
        JSON.stringify([
          calculationType,
          filters ?? [],
          userCurrency,
          withHiddenCash,
          ...(durableRevision ? [durableRevision] : []),
          ...(durableRevision
            ? [['ng-fx-certification-v1', NG_HISTORICAL_FX_POLICY_VERSION]]
            : []),
          // Existing NG snapshots may have consumed an unversioned MANUAL
          // quote even under a current durable revision. Do not reuse them.
          ...(durableRevision &&
          this.configurationService.get(
            'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
          ) === true
            ? [['manual-quote-revision-v1']]
            : []),
          ...(fxContextId ? [['response-fx-v1', fxContextId]] : [])
        ])
      )
      .digest('hex');

    return `${this.getPortfolioSnapshotGenerationPrefix({ userId, generation })}${scopeHash}`;
  }

  public async compactPortfolioSnapshotRevisions({
    userId
  }: {
    userId: string;
  }) {
    if (this.configurationService.get('GHOSTFOLIO_NG') !== true) {
      return;
    }

    try {
      await this.portfolioSnapshotRevisionService?.compact(userId);
    } catch (error) {
      this.logger.warn('Portfolio snapshot revision compaction failed', error);
    }
  }

  // Legacy identity, retained for compatibility and migration tests only.
  public getPortfolioSnapshotKey({
    calculationType,
    filters,
    userId,
    withHiddenCash = false
  }: {
    calculationType: PerformanceCalculationType;
    filters?: Filter[];
    userId: string;
    withHiddenCash?: boolean;
  }) {
    let portfolioSnapshotKey = `${this.getPortfolioSnapshotKeyPrefix({ userId })}-${PORTFOLIO_SNAPSHOT_CACHE_VERSION}-${calculationType}`;

    if (filters && filters.length > 0) {
      const filtersHash = createHash('sha256')
        .update(JSON.stringify(filters))
        .digest('hex');

      portfolioSnapshotKey = `${portfolioSnapshotKey}-${filtersHash}`;
    }

    return withHiddenCash
      ? `${portfolioSnapshotKey}-cash-all`
      : portfolioSnapshotKey;
  }

  public getQuoteKey({ dataSource, symbol }: AssetProfileIdentifier) {
    return `quote-${getAssetProfileIdentifier({ dataSource, symbol })}`;
  }

  public async isHealthy() {
    const HEALTH_CHECK_TIMEOUT = ms('5 seconds');

    const testKey = `__health_check__${randomUUID().replace(/-/g, '')}`;
    const testValue = Date.now().toString();
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        (async () => {
          await this.set(testKey, testValue, HEALTH_CHECK_TIMEOUT);

          const result = await this.get(testKey);

          if (result !== testValue) {
            throw new Error('Redis health check failed: value mismatch');
          }
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Redis health check failed: timeout')),
            HEALTH_CHECK_TIMEOUT
          );
        })
      ]);

      return true;
    } catch (error) {
      this.logger.error(error?.message);

      return false;
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }

      try {
        await this.remove(testKey);
      } catch {}
    }
  }

  public async remove(key: string) {
    return this.cache.del(key);
  }

  /**
   * Removes a key and tells if it was there. Of several parallel calls, only
   * one gets `true`.
   */
  public async removeIfExists(key: string) {
    return this.client.delete(key);
  }

  public async removePortfolioSnapshotsByUserId({
    userId
  }: {
    userId: string;
  }) {
    const generationKey = this.getPortfolioSnapshotGenerationKey({ userId });
    const previous = await this.get(generationKey);

    // Rotate before scanning. Only the observed previous namespace and legacy
    // keys may be deleted: a newer generation can already be in use.
    await this.writePortfolioSnapshotGeneration(generationKey);

    const prefixes = [`${this.getPortfolioSnapshotKeyPrefix({ userId })}-`];

    if (previous) {
      prefixes.push(
        this.getPortfolioSnapshotGenerationPrefix({
          userId,
          generation: previous
        })
      );
    }

    const keys = await this.getKeys(prefixes);

    if (keys.length > 0) {
      await this.cache.mdel(keys);
    }
  }

  public async reset() {
    return this.cache.clear();
  }

  public async set(key: string, value: string, ttl?: number) {
    return this.cache.set(
      key,
      value,
      ttl ?? this.configurationService.get('CACHE_TTL')
    );
  }

  private async getPersistentPortfolioSnapshotRevision(
    userId: string,
    userCurrency: string
  ) {
    if (!this.portfolioSnapshotRevisionService) {
      throw new Error(
        'Persistent portfolio snapshot revision service unavailable'
      );
    }

    if (
      this.configurationService.get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      ) === true
    ) {
      return this.portfolioSnapshotRevisionService.getRevision(
        userId,
        userCurrency,
        true
      );
    }
    return this.portfolioSnapshotRevisionService.getRevision(
      userId,
      userCurrency
    );
  }

  private getPortfolioSnapshotGenerationPrefix({
    userId,
    generation
  }: {
    userId: string;
    generation: string;
  }) {
    const userHash = createHash('sha256').update(userId).digest('hex');

    return `portfolio-valuation-v3-${userHash}-${generation}-`;
  }

  private getPortfolioSnapshotGenerationKey({ userId }: { userId: string }) {
    const userHash = createHash('sha256').update(userId).digest('hex');

    return `portfolio-valuation-epoch-v3-${userHash}`;
  }

  private async getPortfolioSnapshotGeneration({ userId }: { userId: string }) {
    const key = this.getPortfolioSnapshotGenerationKey({ userId });
    const generation = await this.get(key);

    if (generation) {
      return generation;
    }

    let pending = this.pendingGenerations.get(key);

    if (!pending) {
      pending = this.initializePortfolioSnapshotGeneration(key);
      this.pendingGenerations.set(key, pending);
    }

    try {
      return await pending;
    } finally {
      if (this.pendingGenerations.get(key) === pending) {
        this.pendingGenerations.delete(key);
      }
    }
  }

  private async initializePortfolioSnapshotGeneration(key: string) {
    const existing = await this.get(key);

    if (existing) {
      return existing;
    }

    await this.writePortfolioSnapshotGeneration(key);

    // Another API instance may have created or rotated the generation.
    // All candidate tokens are unique, so superseded jobs remain isolated.
    const current = await this.get(key);

    if (!current) {
      throw new Error('Portfolio snapshot generation unavailable');
    }

    return current;
  }

  private async writePortfolioSnapshotGeneration(key: string) {
    // Keyv exposes the write result. Do not silently proceed if Redis rejected it.
    const written = await this.client.set(
      key,
      randomUUID(),
      CACHE_TTL_INFINITE
    );

    if (!written) {
      throw new Error('Portfolio snapshot generation could not be written');
    }
  }

  private getPortfolioSnapshotKeyPrefix({ userId }: { userId: string }) {
    return `portfolio-snapshot-${userId}`;
  }
}
