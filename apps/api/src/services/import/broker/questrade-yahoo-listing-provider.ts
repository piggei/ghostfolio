import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { YahooFinanceService } from '@ghostfolio/api/services/data-provider/yahoo-finance/yahoo-finance.service';

import { Injectable } from '@nestjs/common';

import type { QuestradeListingProvider } from './questrade-instrument-resolver';

async function bounded<T>(
  operation: () => Promise<T>,
  timeout: number
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Listing unavailable')),
          timeout
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
/** Use actual Yahoo APIs, never the configurable provider alias. */
@Injectable()
export class QuestradeYahooListingProvider implements QuestradeListingProvider {
  constructor(
    private readonly yahoo: YahooFinanceService,
    private readonly config: ConfigurationService
  ) {}
  enabled(): boolean {
    const sources: unknown = this.config.get('DATA_SOURCES');
    return Array.isArray(sources) && sources.includes('YAHOO');
  }
  async search(input: { query: string; requestTimeout: number }) {
    if (!this.enabled()) throw new Error('Listing provider unavailable');
    const result = await bounded(
      () =>
        this.yahoo.search({
          query: input.query,
          requestTimeout: input.requestTimeout
        }),
      input.requestTimeout
    );
    return {
      status: result.status,
      items: result.items.map(({ symbol }) => ({ symbol }))
    };
  }
  async getListingQuote(input: { symbol: string; requestTimeout: number }) {
    if (!this.enabled()) throw new Error('Listing provider unavailable');
    const result = await bounded(
      () =>
        this.yahoo.getListingQuote({
          symbol: input.symbol,
          requestTimeout: input.requestTimeout
        }),
      input.requestTimeout
    );
    if (result && (typeof result.name !== 'string' || result.name.length > 512))
      return undefined;
    return result;
  }
}
