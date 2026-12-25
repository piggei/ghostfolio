import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { FetchService } from '@ghostfolio/api/services/fetch/fetch.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';

import { Injectable, Logger } from '@nestjs/common';

import {
  CnnMarketSentiment,
  parseCnnMarketSentiment
} from './cnn-market-sentiment.helper';

const URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata';
const CACHE_KEY = 'market-sentiment-cnn-v1';
const REFRESH_INTERVAL = 30 * 60_000;
const FAILURE_INTERVAL = 5 * 60_000;
const RETENTION = 7 * 86_400_000;

interface CachedSentiment {
  fetchedAt: number;
  data: CnnMarketSentiment;
}

export interface MarketSentimentResult extends CnnMarketSentiment {
  stale: boolean;
}

@Injectable()
export class CnnMarketSentimentService {
  private readonly logger = new Logger(CnnMarketSentimentService.name);
  private cached?: CachedSentiment;
  private retryAfter = 0;
  private pending?: Promise<MarketSentimentResult | undefined>;

  public constructor(
    private readonly configurationService: ConfigurationService,
    private readonly fetchService: FetchService,
    private readonly redisCacheService: RedisCacheService
  ) {}

  public async get(): Promise<MarketSentimentResult | undefined> {
    if (!this.configurationService.get('ENABLE_FEATURE_FEAR_AND_GREED_INDEX')) {
      return undefined;
    }

    this.pending ??= this.load();

    const pending = this.pending;

    try {
      return await pending;
    } finally {
      if (this.pending === pending) {
        this.pending = undefined;
      }
    }
  }

  private async load(): Promise<MarketSentimentResult | undefined> {
    const now = Date.now();

    try {
      const raw = await this.redisCacheService.get(CACHE_KEY);

      if (raw) {
        const candidate = JSON.parse(raw) as CachedSentiment;

        if (
          Number.isFinite(candidate.fetchedAt) &&
          candidate.fetchedAt <= now &&
          candidate.fetchedAt > now - RETENTION &&
          (!this.cached || candidate.fetchedAt > this.cached.fetchedAt)
        ) {
          const data = candidate.data;
          const validated = parseCnnMarketSentiment(
            {
              fear_and_greed: { score: data.score, timestamp: data.updatedAt },
              fear_and_greed_historical: {
                data: data.historicalData.map(({ date, value }) => ({
                  x: Date.parse(date),
                  y: value
                }))
              }
            },
            now
          );

          this.cached = { fetchedAt: candidate.fetchedAt, data: validated };
        }
      }
    } catch {
      // A cache outage must not prevent use of the last in-process result.
    }

    if (this.cached && now - this.cached.fetchedAt < REFRESH_INTERVAL) {
      return this.result(now, false);
    }

    if (now < this.retryAfter) {
      return this.result(now, true);
    }

    try {
      const response = await this.fetchService.fetch(
        URL,
        {
          headers: { Accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(
            this.configurationService.get('REQUEST_TIMEOUT')
          )
        },
        { allowWebFetch: false }
      );

      if (!response.ok) {
        throw new Error('CNN sentiment HTTP ' + response.status);
      }

      const data = parseCnnMarketSentiment(await response.json(), Date.now());

      if (
        this.cached &&
        Date.parse(data.updatedAt) < Date.parse(this.cached.data.updatedAt)
      ) {
        throw new Error('CNN sentiment timestamp regressed');
      }

      this.cached = { fetchedAt: Date.now(), data };
      this.retryAfter = 0;

      try {
        await this.redisCacheService.set(
          CACHE_KEY,
          JSON.stringify(this.cached),
          RETENTION
        );
      } catch {
        // The validated response is still usable in this API instance.
      }

      return this.result(Date.now(), false);
    } catch {
      this.retryAfter = Date.now() + FAILURE_INTERVAL;
      this.logger.warn('CNN market sentiment unavailable');

      return this.result(Date.now(), true);
    }
  }

  private result(
    now: number,
    stale: boolean
  ): MarketSentimentResult | undefined {
    if (
      !this.cached ||
      now - Date.parse(this.cached.data.updatedAt) >= RETENTION
    ) {
      return undefined;
    }

    return {
      ...this.cached.data,
      stale:
        stale || now - Date.parse(this.cached.data.updatedAt) >= 3 * 86_400_000
    };
  }
}
